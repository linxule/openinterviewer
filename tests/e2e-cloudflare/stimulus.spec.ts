// Cloudflare production-artifact browser journey for Prototype/Stimulus user
// testing: HTML upload, consent disclosure sentence, unsaved "Try it" rehearsal,
// live participant split-pane at >= 1024px, mobile 375px Segment switching
// without resetting sandboxed srcdoc localStorage state, milestone capture,
// and Export v2 archive verification.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import { ANSWER, GREETING } from './fixtureData.mjs';
import { control, createStudy, fixtureState, generateLink } from './journey';

const PROTOTYPE_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Triage</title></head>
  <body>
    <p id="state">Idle</p>
    <button id="assign" type="button">Assign patient</button>
    <script>
      window.localStorage.setItem('triage_boot', 'ready');
      window.openinterviewer.milestone('Board ready', window.localStorage.getItem('triage_boot'), 'ready');
      document.getElementById('assign').addEventListener('click', function () {
        var nextCount = Number(window.localStorage.getItem('clicks') || '0') + 1;
        window.localStorage.setItem('clicks', String(nextCount));
        document.getElementById('state').textContent = 'Assigned ' + nextCount;
        window.openinterviewer.milestone('Assigned patient', 'count=' + nextCount, 'action');
      });
    </script>
  </body>
</html>`;

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('researcher attaches an HTML prototype, rehearses in Try it, participant uses desktop split-pane & 375px Segment switcher without losing iframe state, and Export v2 includes stimulus HTML + milestone events', async ({
  page,
  browser,
  request,
}) => {
  const { studyId } = await createStudy(page, `Stimulus workflow ${Date.now()}`);
  await page.goto(`/studies/${studyId}/protocol`);

  const stimulusSection = page.getByRole('region', { name: 'Prototype or artifact', exact: true });
  await stimulusSection.getByRole('button', { name: 'Show Prototype or artifact', exact: true }).click();
  await stimulusSection
    .locator('label', { has: page.getByRole('radio', { name: 'HTML prototype', exact: true }) })
    .click();
  await stimulusSection.getByLabel('Title', { exact: true }).fill('Triage board');
  await stimulusSection.getByLabel('Task (optional)', { exact: true }).fill('Try assigning a patient before answering.');

  await stimulusSection.getByLabel('HTML file', { exact: true }).setInputFiles({
    name: 'triage.html',
    mimeType: 'text/html',
    buffer: Buffer.from(PROTOTYPE_HTML, 'utf8'),
  });
  await expect(stimulusSection.getByText('Attached triage.html.', { exact: true })).toBeVisible();

  await stimulusSection.getByRole('button', { name: 'Add this sentence to the consent page', exact: true }).click();
  await expect(stimulusSection.getByText(/Added as block \d+\./)).toBeVisible();

  // Rehearse unsaved draft HTML prototype in Try it before saving version 2.
  await page.getByRole('button', { name: 'Try it', exact: true }).click();
  await page.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(page.getByText(GREETING, { exact: true })).toBeVisible();

  const tryFrame = page.frameLocator('iframe[title="Triage board"]');
  await tryFrame.getByRole('button', { name: 'Assign patient', exact: true }).click();
  await expect(tryFrame.locator('#state')).toHaveText('Assigned 1');

  await page.getByRole('button', { name: 'Back to the protocol', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/Saved as version 2\./)).toBeVisible();

  const linkPath = await generateLink(page, studyId);

  // Participant completes the interview across desktop (>= 1024px) and phone (375px) viewports.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const participant = await context.newPage();
  await participant.goto(linkPath);
  await expect(
    participant.getByText(/interactive artifact or prototype is shown alongside the conversation/),
  ).toBeVisible();
  await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();

  const protoIframe = participant.locator('iframe[title="Triage board"]');
  await expect(protoIframe).toBeVisible();
  expect(await protoIframe.getAttribute('sandbox')).toBe('allow-scripts allow-forms');

  const liveFrame = participant.frameLocator('iframe[title="Triage board"]');
  await liveFrame.getByRole('button', { name: 'Assign patient', exact: true }).click();
  await expect(liveFrame.locator('#state')).toHaveText('Assigned 1');

  // Switch to 375px phone viewport: verify no horizontal scroll and Segment switching preserves iframe DOM & storage state!
  await participant.setViewportSize({ width: 375, height: 812 });
  expect(await participant.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await participant.getByTestId('participant-pane-stimulus').click();
  await expect(liveFrame.locator('#state')).toHaveText('Assigned 1');
  await liveFrame.getByRole('button', { name: 'Assign patient', exact: true }).click();
  await expect(liveFrame.locator('#state')).toHaveText('Assigned 2');

  await participant.getByTestId('participant-pane-interview').click();
  await participant.getByLabel('Your response', { exact: true }).fill(ANSWER);
  await participant.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(participant.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
  await context.close();

  // Download Export v2 study archive and verify stimulus/<id>.html and interviews.jsonl stimulusEvents.
  await page.goto(`/studies/${studyId}/files`);
  const downloadBtn = page.getByRole('button', { name: 'Download study archive', exact: true });
  await expect(downloadBtn).toBeEnabled();
  const downloadPromise = page.waitForEvent('download');
  await downloadBtn.click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));

  const stimFiles = Object.keys(zip.files).filter((name) => name.startsWith('stimulus/') && name.endsWith('.html'));
  expect(stimFiles).toHaveLength(1);
  expect(await zip.file(stimFiles[0])!.async('string')).toBe(PROTOTYPE_HTML);

  const jsonlRaw = await zip.file('interviews.jsonl')!.async('string');
  const record = JSON.parse(jsonlRaw.trim().split('\n')[0]) as {
    turns: Array<{ text: string }>;
    stimulusEvents: Array<{ kind: string; label: string; detail: string | null }>;
  };
  expect(record.turns[1].text).toBe(ANSWER);
  expect(record.stimulusEvents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'ready', label: 'Board ready', detail: 'ready' }),
      expect.objectContaining({ kind: 'action', label: 'Assigned patient', detail: 'count=1' }),
      expect.objectContaining({ kind: 'action', label: 'Assigned patient', detail: 'count=2' }),
    ]),
  );
  expect((await fixtureState(request)).refused).toEqual([]);
});
