// Cloudflare production-artifact 6.0 research journey across Overview,
// Protocol, /p/<code> -> /p/interview, Interviews, Analysis, and Files.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { ANSWER, COMPARISON, INSIGHT } from './fixtureData.mjs';
import { askWholeTranscripts, deletePopulatedStudy } from './release-journey';
import {
  closeParticipant,
  control,
  count,
  createStudy,
  fixtureState,
  generateLink,
  participantCompletes,
  rpcCall,
} from './journey';

async function expectNoHorizontalScrollAt375(page: Page): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function downloadStudyZip(page: Page, studyId: string): Promise<JSZip> {
  await page.goto(`/studies/${studyId}/files`);
  const button = page.getByRole('button', { name: 'Download study archive', exact: true });
  await expect(button).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await button.click();
  const download = await downloaded;
  expect(await download.failure()).toBeNull();
  return JSZip.loadAsync(await readFile((await download.path())!));
}

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('participant finishes before reading runs; background reading completes after tab close; researcher retries a failed reading, runs comparison & transcript ask, exports and deletes', async ({ page, browser, request }) => {
  const { studyUrl, studyId } = await createStudy(page, `Workflow study ${Date.now()}`, {
    interviewEffort: 'high',
    codeLabel: 'Context note',
    analysisEffort: 'xhigh',
  });
  const linkPath = await generateLink(page, studyId);

  // Hold reading so completion of the participant's conversation never waits on queued reading.
  await control(request, 'hold-reading');
  const first = await participantCompletes(browser, linkPath);
  await closeParticipant(first);
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);
  expect((await fixtureState(request)).heldReading).toBe(1);
  await control(request, 'release-reading');

  // Participant 2: reading fails with a known provider rejection.
  await control(request, 'fail-next-reading');
  const second = await participantCompletes(browser, linkPath);
  await closeParticipant(second);
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(2);
  expect((await fixtureState(request)).pendingReadingFailures).toBe(0);

  // Overview shows 2 complete interviews with separate ready vs failed counts (never lumping failed into unread).
  await page.goto(studyUrl);
  await expect(page.getByText('2 interviews, all complete.', { exact: true })).toBeVisible();
  const studyProgress = page.getByRole('region', { name: 'Study progress', exact: true });
  await expect(studyProgress.getByText(/1 reading ready/)).toBeVisible();
  await expect(studyProgress.getByText(/1 failed/)).toBeVisible();
  await expect(studyProgress.getByText(/unread/)).toHaveCount(0);
  await expect(studyProgress.getByRole('link', { name: /\(High thinking\)/ })).toHaveAttribute(
    'href',
    `/studies/${studyId}/interview-protocol#interviewer`,
  );
  await expect(studyProgress.getByRole('link', { name: /\(XHigh thinking\)/ })).toHaveAttribute(
    'href',
    `/studies/${studyId}/analysis-protocol#models`,
  );
  await page.getByRole('link', { name: 'Interviews', exact: true }).click();
  await expect(page.getByRole('link', { name: /Interview 1/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Interview 2/ })).toBeVisible();
  await expect(page.getByText(/1 failed/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Get reading/ })).toHaveCount(0);
  await expectNoHorizontalScrollAt375(page);

  // Interview 1 has its completed reading and suggested passage.
  await page.goto(`/studies/${studyId}/interviews/1`);
  await expect(page.getByText(INSIGHT, { exact: true })).toBeVisible();
  await expect(page.getByText('Remembering context').first()).toBeVisible();

  // Interview 2 shows the failed reading without leaking raw provider error text; retry succeeds once.
  await page.goto(`/studies/${studyId}/interviews/2`);
  await expect(page.getByText('The last reading failed. Nothing was added.', { exact: true })).toBeVisible();
  await expect(page.getByText('Synthetic rejection')).toHaveCount(0);
  await page.getByRole('button', { name: 'Get a new reading', exact: true }).click();
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(3);
  await expect.poll(async () => {
    const checkForIt = page.getByRole('button', { name: 'Check for it', exact: true });
    if (await checkForIt.isVisible()) await checkForIt.click();
    return await page.getByText(INSIGHT, { exact: true }).isVisible();
  }, { timeout: 30_000 }).toBe(true);

  // Analysis place: run cross-case comparison over marked/suggested passages, then ask whole transcripts.
  await page.goto(`/studies/${studyId}/analysis`);
  await page.getByRole('button', { name: 'Run comparison', exact: true }).click();
  await expect.poll(() => count(request, 'comparison'), { timeout: 60_000 }).toBe(1);
  await expect.poll(async () => {
    const checkStatus = page.getByRole('button', { name: 'Check status', exact: true });
    if (await checkStatus.isVisible()) await checkStatus.click();
    return await page.getByText(COMPARISON.patterns[0].centralIdea, { exact: true }).isVisible();
  }, { timeout: 30_000 }).toBe(true);

  await askWholeTranscripts(page, studyId);
  expect(await count(request, 'exploration')).toBe(1);
  await expectNoHorizontalScrollAt375(page);

  // Files place: study ZIP archive + standalone protocol Markdown downloads + combined transcripts Markdown + study deletion.
  const zip = await downloadStudyZip(page, studyId);
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as { complete: boolean; counts: Record<string, number> };
  expect(manifest.complete).toBe(true);
  expect(manifest.counts).toMatchObject({ interviews: 2, readings: 2, comparisons: 1 });
  expect(await zip.file('transcripts.md')!.async('string')).toContain(ANSWER);
  expect(await zip.file('readings.csv')!.async('string')).toContain(INSIGHT);
  expect(await zip.file('interview-protocol/version-3.md')!.async('string')).toContain('— interview protocol');
  expect(await zip.file('analysis-protocol/version-3.md')!.async('string')).toContain('**Context note**');

  const ipDownloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download interview protocol (.md)', exact: true }).click();
  const interviewProtocolMd = await readFile((await (await ipDownloaded).path())!, 'utf8');
  expect(interviewProtocolMd).toContain('— interview protocol');
  expect(interviewProtocolMd).toContain('How do people resume research after a break?');
  expect(interviewProtocolMd).toContain('high');

  const apDownloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download analysis protocol (.md)', exact: true }).click();
  const analysisProtocolMd = await readFile((await (await apDownloaded).path())!, 'utf8');
  expect(analysisProtocolMd).toContain('— analysis protocol');
  expect(analysisProtocolMd).toContain('**Context note**');
  expect(analysisProtocolMd).toContain('xhigh');

  // Interview effort and codebook edits bumped versions 2 and 3 without changing consent, so Consent pages lists only version 1.
  const consentRegion = page.getByRole('region', { name: 'Consent pages', exact: true });
  await expect(consentRegion.getByText('1 saved version.', { exact: true })).toBeVisible();

  const mdDownloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download transcripts (.md)', exact: true }).click();
  const transcripts = await readFile((await (await mdDownloaded).path())!, 'utf8');
  expect(transcripts).toContain(ANSWER);
  expect(transcripts.trimEnd()).toMatch(/<!-- openinterviewer-export-v2 complete: [A-Za-z0-9-]+; 2 interviews -->$/);

  const state = await fixtureState(request);
  expect(state.refused).toEqual([]);
  expect(state.calls.filter((call) => call.operation === 'opening')).toHaveLength(2);
  expect(state.calls.filter((call) => call.operation === 'answer')).toHaveLength(2);
  expect(state.calls.filter((call) => call.operation === 'reading')).toHaveLength(3);
  expect(state.calls.filter((call) => call.operation === 'comparison')).toHaveLength(1);
  expect(state.calls.filter((call) => call.operation === 'exploration')).toHaveLength(1);

  await deletePopulatedStudy(page, studyId);
  const deletedContext = await browser.newContext();
  const deletedLink = await deletedContext.newPage();
  await deletedLink.goto(linkPath);
  await expect(deletedLink.getByRole('heading', { name: /This link does not work/ })).toBeVisible();
  await deletedContext.close();
});

test('pausing collection on Overview preserves study revision and resumes the same link; Ask reads transcripts even when reading failed', async ({ page, browser, request }) => {
  const { studyUrl, studyId } = await createStudy(page);
  const linkPath = await generateLink(page, studyId);

  await page.goto(studyUrl);
  await page.getByRole('button', { name: 'Pause new interviews', exact: true }).click();
  await expect(page.getByText('New interviews are paused.', { exact: true }).first()).toBeVisible();
  expect((await rpcCall<{ study: { revision: number } }>(page, 'readStudy', { studyId })).study.revision).toBe(1);

  const pausedContext = await browser.newContext();
  const pausedLink = await pausedContext.newPage();
  await pausedLink.goto(linkPath);
  await expect(pausedLink.getByRole('heading', { name: 'This study is not taking new participants at the moment.', exact: true })).toBeVisible();
  await pausedContext.close();

  await page.getByRole('button', { name: 'Take participants again', exact: true }).click();
  expect((await rpcCall<{ study: { revision: number } }>(page, 'readStudy', { studyId })).study.revision).toBe(1);

  await control(request, 'fail-next-reading');
  await closeParticipant(await participantCompletes(browser, linkPath));
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);

  await askWholeTranscripts(page, studyId);
  expect(await count(request, 'reading')).toBe(1);
  expect(await count(request, 'exploration')).toBe(1);
  expect((await fixtureState(request)).refused).toEqual([]);
});

test('New study starting with Import transcripts opens the importer on arrival (?import=1), shows No reading yet, and queues unread readings in batch', async ({
  page,
  request,
}) => {
  await createStudy(page, `Import doorway ${Date.now()}`, { startWith: 'import' });
  // ?import=1 opens Import a transcript immediately without clicking Import transcript.
  const importRegion = page.getByRole('region', { name: 'Import a transcript', exact: true });
  await expect(importRegion).toBeVisible();

  await importRegion
    .getByLabel('Transcript text', { exact: true })
    .fill(`Interviewer: Tell me about resuming after a break.\nParticipant: ${ANSWER}`);
  await importRegion.getByRole('button', { name: 'Import transcript', exact: true }).click();

  await expect(page.getByText(/Imported Interview 1\./)).toBeVisible();
  const row = page.getByRole('link', { name: /^Interview 1\b/ });
  await expect(row).toContainText('No reading yet');

  await page.getByRole('button', { name: 'Get reading for 1 unread interview', exact: true }).click();
  await expect(page.getByText('Asked for a reading for 1 interview.', { exact: true })).toBeVisible();
  await expect(row).toContainText('Reading running');
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);
  expect((await fixtureState(request)).refused).toEqual([]);
});
