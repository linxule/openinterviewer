// Cloudflare production-artifact 6.5 workflow: timed .vtt transcript import,
// recording-offset display + browser-local audio seeking, multi-model reading
// comparison, Analysis reading-model lens + Origin-grouped Comparisons and Ask,
// and Export v2 verification.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { ANSWER, COMPARISON, EXPLORATION_TEXT, GREETING } from './fixtureData.mjs';
import {
  closeParticipant,
  control,
  count,
  createStudy,
  fixtureState,
  generateLink,
  participantCompletes,
} from './journey';

function silentWavBuffer(seconds = 14, sampleRate = 8000): Buffer {
  const dataBytes = seconds * sampleRate;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); // PCM subchunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28); // Byte rate (8-bit mono)
  buf.writeUInt16LE(1, 32); // Block align
  buf.writeUInt16LE(8, 34); // Bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  buf.fill(0x80, 44); // 8-bit PCM silence midpoint
  return buf;
}

async function expectNoHorizontalScrollAt375(page: Page): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
}

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('timed .vtt import, local audio seek, multi-model reading comparison, reading lens, grouped Comparison & Ask, and Export v2 offsets', async ({
  page,
  browser,
  request,
}) => {
  const { studyId } = await createStudy(page, `v6.5 Workflow ${Date.now()}`, { codeLabel: 'Context note' });
  const linkPath = await generateLink(page, studyId);

  // 1. Live participant completes Interview 1 ("Conducted here"), queueing reading #1 (gpt-6.2-sol).
  await closeParticipant(await participantCompletes(browser, linkPath));
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);

  // 2. Import timed .vtt Interview 2 ("Imported") with "Get a reading after importing".
  await page.goto(`/studies/${studyId}/interviews`);
  await page.getByRole('button', { name: 'Import transcript', exact: true }).click();
  const vtt = [
    'WEBVTT',
    '',
    '00:00:02.000 --> 00:00:08.000',
    `<v Dr. Lin>${GREETING}`,
    '',
    '00:00:10.000 --> 00:00:18.000',
    `<v Maya>${ANSWER}`,
  ].join('\n');
  await page.getByLabel('Transcript file', { exact: true }).setInputFiles({
    name: 'field-call.vtt',
    mimeType: 'text/vtt',
    buffer: Buffer.from(vtt, 'utf8'),
  });
  await expect(page.getByRole('list', { name: 'Speakers found', exact: true })).toBeVisible();
  await page.getByText('Get a reading after importing', { exact: true }).click();
  await page.getByRole('button', { name: 'Import transcript', exact: true }).click();
  await expect(page.getByText(/Imported Interview 2 and asked for a reading\./)).toBeVisible();
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(2);

  // 3. Interview 2 page: verify stacked recording offsets, browser-local WAV playback/seek, and contrasting reading.
  await page.goto(`/studies/${studyId}/interviews/2`);
  await expect(page.getByText('0:02', { exact: true })).toBeVisible();
  await expect(page.getByText('0:10', { exact: true })).toBeVisible();

  await page.locator('input[type="file"][accept="audio/*"]').setInputFiles({
    name: 'field-call.wav',
    mimeType: 'audio/wav',
    buffer: silentWavBuffer(14),
  });
  await expect(page.getByText('Attached field-call.wav. Stays in this browser only and clears on reload.', { exact: true })).toBeVisible();
  const seekBtn = page.getByRole('button', { name: 'Play from 0:10, turn 2', exact: true });
  await seekBtn.click();
  await expect(seekBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('audio').evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThanOrEqual(9.5);

  await page.getByRole('button', { name: 'Detach audio', exact: true }).click();
  await expect(page.getByText('Detached field-call.wav.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Play from/ })).toHaveCount(0);
  await expect(page.getByText('0:10', { exact: true })).toBeVisible();
  await expectNoHorizontalScrollAt375(page);

  // Request a second reading on Interview 2 with a contrasting model (GPT-6 Luna) and verify side-by-side comparison.
  await page.getByRole('button', { name: 'Choose the model', exact: true }).click();
  await page.getByRole('group', { name: 'OpenAI', exact: true }).getByRole('radio', { name: /GPT-6 Luna/ }).check();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Get a new reading', exact: true }).click();
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(3);
  await expect.poll(async () => {
    const checkForIt = page.getByRole('button', { name: 'Check for it', exact: true });
    if (await checkForIt.isVisible()) await checkForIt.click();
    return await page.getByRole('heading', { name: 'Compared with openai:gpt-6.2-sol', exact: true }).isVisible();
  }, { timeout: 30_000 }).toBe(true);
  await expect(page.getByRole('heading', { name: 'Both marked', exact: true })).toBeVisible();

  // 4. Analysis place: reading-model lens, Origin-grouped Comparison with timed citation, and Origin-grouped Ask.
  await page.goto(`/studies/${studyId}/analysis`);
  const lensSelect = page.getByRole('combobox', { name: 'Readings shown', exact: true });
  await expect(lensSelect).toBeVisible();
  await expect(lensSelect.locator('option')).toHaveText([
    'Latest reading',
    'openai:gpt-6-luna',
    'openai:gpt-6.2-sol',
  ]);

  const comparisons = page.getByRole('region', { name: 'Comparisons', exact: true });
  await comparisons.getByText('Origin', { exact: true }).click();
  await expect(comparisons.getByText('Conducted here: 1 interview · Imported: 1 interview')).toBeVisible();
  await comparisons.getByRole('button', { name: 'Run comparison', exact: true }).click();
  await expect.poll(() => count(request, 'comparison'), { timeout: 60_000 }).toBe(1);
  await expect.poll(async () => {
    const checkStatus = comparisons.getByRole('button', { name: 'Check status', exact: true });
    if (await checkStatus.isVisible()) await checkStatus.click();
    return await comparisons.getByText(COMPARISON.patterns[0].centralIdea, { exact: true }).isVisible();
  }, { timeout: 30_000 }).toBe(true);

  await expect(comparisons.getByText('Groups compared', { exact: true })).toBeVisible();
  await expect(comparisons.getByText('Conducted here: 1 interview · Imported: 1 interview').first()).toBeVisible();
  await comparisons.getByRole('button', { name: '2.t2', exact: true }).click();
  await expect(comparisons.getByText('Interview 2 · turn 2 · 0:10')).toBeVisible();

  await page.getByText('Ask about whole transcripts', { exact: true }).click();
  const askRegion = page.getByRole('region', { name: 'Ask about whole transcripts', exact: true });
  await askRegion.getByText('Origin', { exact: true }).click();
  await askRegion.getByLabel('Question', { exact: true }).fill('How do conducted and imported interviews compare?');
  await askRegion.getByRole('button', { name: 'Ask transcripts', exact: true }).click();
  await expect(askRegion.getByText(EXPLORATION_TEXT, { exact: true })).toBeVisible();
  await expect(askRegion.getByText('Asked across groups', { exact: true })).toBeVisible();
  await expectNoHorizontalScrollAt375(page);

  // 5. Files place: verify Export v2 ZIP holds Schema 8 offsets and grouped comparison provenance.
  await page.goto(`/studies/${studyId}/files`);
  const downloadBtn = page.getByRole('button', { name: 'Download study archive', exact: true });
  await expect(downloadBtn).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await downloadBtn.click();
  const download = await downloaded;
  expect(await download.failure()).toBeNull();
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));

  const turnsCsv = await zip.file('turns.csv')!.async('string');
  expect(turnsCsv).toContain('"recording_offset_ms"');
  expect(turnsCsv).toContain(',"2000",');
  expect(turnsCsv).toContain(',"10000",');

  const jsonlLines = (await zip.file('interviews.jsonl')!.async('string')).trim().split('\n');
  const importedRecord = JSON.parse(jsonlLines[1]) as {
    imported?: unknown;
    turns: Array<{ offsetMs?: number | null }>;
  };
  expect(importedRecord.imported).toBeTruthy();
  expect(importedRecord.turns.map((turn) => turn.offsetMs)).toEqual([2000, 10000]);

  const studyJson = JSON.parse(await zip.file('study.json')!.async('string')) as {
    comparisons: Array<{ groups?: Array<{ label: string }> | null }>;
  };
  expect(studyJson.comparisons[0].groups?.map((g) => g.label)).toEqual(['Conducted here', 'Imported']);

  expect((await fixtureState(request)).refused).toEqual([]);
});
