// Cloudflare production-artifact 6.6 browser workflow:
// 1. Researcher configures an HTML prototype with observeInteractions: true and
//    interviewerVoice: 'provider', adds the offered consent disclosures, and saves.
// 2. Participant enters /p/<code>, reads the consent disclosures, interacts with
//    the sandboxed HTML prototype (confirming dynamic <input> text never leaks into
//    milestones while static button clicks emit milestones), uses "Point to part of
//    the prototype" on 375x812 mobile Prototype view to attach a redacted visual
//    snapshot to their next answer, and exercises "Hear it again" / "Mute" /
//    "Unmute" controls cleanly at desktop and 375x812 mobile without console errors
//    or horizontal overflow.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { FOLLOWUP, GREETING } from './fixtureData.mjs';
import { control, createStudy, fixtureState, generateLink } from './journey';

const PROTOTYPE_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Checkout Flow</title></head>
  <body style="font-family: sans-serif; padding: 16px;">
    <h1 id="heading">Checkout</h1>
    <label for="secret-note">Personal note</label>
    <input id="secret-note" type="text" placeholder="Type private text" />
    <button id="continue-btn" type="button">Continue checkout</button>
    <p id="status">Waiting</p>
    <script>
      document.getElementById('continue-btn').addEventListener('click', function () {
        document.getElementById('status').textContent = 'Continued';
      });
    </script>
  </body>
</html>`;

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('v6.6 HTML observation, consent sentences, 375px prototype pointing snapshot, and spoken interviewer controls', async ({
  page,
  browser,
  request,
}) => {
  const errors: string[] = [];
  const trackErrors = (target: Page) => {
    target.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    target.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
  };
  trackErrors(page);

  const { studyId } = await createStudy(page, `v6.6 Experience ${Date.now()}`);
  await page.goto(`/studies/${studyId}/protocol`);

  // 1. Configure interviewerVoice: 'provider' and add its consent sentence.
  const settingsRegion = page.getByRole('region', { name: 'Settings', exact: true });
  await settingsRegion.getByRole('button', { name: 'Show Settings', exact: true }).click();
  await settingsRegion.getByRole('radio', { name: 'Spoken aloud by an AI voice service', exact: true }).check();
  await expect(settingsRegion.getByText(/questions may be spoken aloud using speech synthesis from an AI service/i)).toBeVisible();
  await settingsRegion.getByRole('button', { name: 'Add this sentence to the consent page', exact: true }).click();
  await expect(settingsRegion.getByText(/Added as block \d+\./)).toBeVisible();

  // 2. Configure HTML prototype with observeInteractions: true and add both prototype consent sentences.
  const stimulusSection = page.getByRole('region', { name: 'Prototype or artifact', exact: true });
  await stimulusSection.getByRole('button', { name: 'Show Prototype or artifact', exact: true }).click();
  await stimulusSection
    .locator('label', { has: page.getByRole('radio', { name: 'HTML prototype', exact: true }) })
    .click();
  await stimulusSection.getByLabel('Title', { exact: true }).fill('Checkout board');
  await stimulusSection.getByLabel('Task (optional)', { exact: true }).fill('Enter a note and press Continue checkout.');
  await stimulusSection.getByLabel('HTML file', { exact: true }).setInputFiles({
    name: 'checkout.html',
    mimeType: 'text/html',
    buffer: Buffer.from(PROTOTYPE_HTML, 'utf8'),
  });
  await expect(stimulusSection.getByText('Attached checkout.html.', { exact: true })).toBeVisible();

  await stimulusSection.getByRole('checkbox', { name: 'Observe prototype interactions', exact: true }).check();
  await expect(stimulusSection.getByText(/Text you type into fields inside the prototype is not recorded/)).toBeVisible();

  // Add the offered stimulus and observed-interaction consent sentences.
  const addButtons = stimulusSection.getByRole('button', { name: 'Add this sentence to the consent page', exact: true });
  await expect(addButtons).toHaveCount(2);
  await addButtons.first().click();
  await expect(addButtons).toHaveCount(1);
  await addButtons.first().click();
  await expect(addButtons).toHaveCount(0);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/Saved as version 2\./)).toBeVisible();

  const linkPath = await generateLink(page, studyId);
  await control(request, 'continue-on-answer');

  // 3. Participant opens /p/<code>, reads consent disclosures, and enters the interview.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const participant = await context.newPage();
  trackErrors(participant);

  await participant.goto(linkPath);
  await expect(participant.getByText(/spoken aloud using speech synthesis from an AI service/i)).toBeVisible();
  await expect(participant.getByText(/interactive artifact or prototype is shown alongside/i)).toBeVisible();
  await expect(participant.getByText(/Text you type into fields inside the prototype is not recorded/i)).toBeVisible();
  await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(participant.getByRole('log').getByText(GREETING, { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(participant);

  // Spoken interviewer controls render and work cleanly; /p/api/speak hits gpt-audio-1.5 via AI Gateway.
  const hearAgain = participant.getByRole('button', { name: 'Hear it again', exact: true });
  const mute = participant.getByRole('button', { name: 'Mute', exact: true });
  await expect(hearAgain).toBeVisible();
  await expect(mute).toBeVisible();
  await expect.poll(() => fixtureState(request).then((s) => s.calls.filter((c) => c.operation === 'speech').length), {
    timeout: 15_000,
  }).toBe(1);

  await hearAgain.click();
  await expect(participant.locator('p.sr-only[aria-live="polite"]')).toHaveText('');
  await mute.click();
  const unmute = participant.getByRole('button', { name: 'Unmute', exact: true });
  await expect(unmute).toBeVisible();
  await unmute.click();
  await expect(mute).toBeVisible();

  // Interact with sandboxed prototype on desktop: typed <input> value must NOT leak while static button press emits milestone.
  const protoFrame = participant.frameLocator('iframe[title="Checkout board"]');
  await protoFrame.locator('#secret-note').fill('SECRET_PII_JOHN_DOE_42');
  await protoFrame.getByRole('button', { name: 'Continue checkout', exact: true }).click();
  await expect(protoFrame.locator('#status')).toHaveText('Continued');

  // Switch to 375x812 mobile viewport: verify zero overflow and point to part of the prototype in the Prototype tab.
  await participant.setViewportSize({ width: 375, height: 812 });
  await expectNoHorizontalScroll(participant);
  await participant.getByTestId('participant-pane-stimulus').click();
  await expectNoHorizontalScroll(participant);
  await expect(protoFrame.locator('#secret-note')).toHaveValue('SECRET_PII_JOHN_DOE_42');

  await participant.getByRole('button', { name: 'Point to part of the prototype', exact: true }).click();
  await expect(participant.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await expect(participant.getByText(/Click or tap a part of the prototype to choose it/)).toBeVisible();

  // Clicking the button while pointing captures a redacted snapshot (without finishing the form click) and cancels pointing mode.
  await protoFrame.getByRole('button', { name: 'Continue checkout', exact: true }).click();
  await expect(participant.getByText('Attached the pointed area to your next answer.', { exact: true })).toBeVisible();
  await expect(participant.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);

  // Switch back to Interview view on 375px and send the answer carrying both observations and the pointed snapshot.
  await participant.getByTestId('participant-pane-interview').click();
  await expectNoHorizontalScroll(participant);
  await participant.getByLabel('Your response', { exact: true }).fill('I pointed at Continue checkout.');
  await participant.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(participant.getByRole('log').getByText(FOLLOWUP, { exact: true })).toBeVisible();
  await expect(participant.getByText('Attached the pointed area to your next answer.', { exact: true })).toHaveCount(0);

  // Finish the interview cleanly.
  await participant.getByRole('button', { name: 'Finish', exact: true }).click();
  await participant.getByRole('button', { name: 'Finish', exact: true }).last().click();
  await expect(participant.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
  await context.close();

  // 4. Verify AI Gateway calls: speech synthesized via gpt-audio-1.5, answer turn carried input_image + static milestones with zero PII leak.
  const state = await fixtureState(request);
  expect(state.refused).toEqual([]);
  expect(state.inbound).toContain('POST /p/api/speak');
  const speechCalls = state.calls.filter((c) => c.operation === 'speech');
  expect(speechCalls.length).toBeGreaterThanOrEqual(1);
  expect(speechCalls.every((c) => c.model === 'gpt-audio-1.5' && c.status === 200)).toBe(true);

  const answerCall = state.calls.find((c) => c.operation === 'answer');
  expect(answerCall).toBeDefined();
  expect(answerCall?.hasImage).toBe(true);
  expect(answerCall?.observations).toContain('Pressed button "Continue checkout"');
  expect(answerCall?.observations).toContain('Pointed to button "Continue checkout"');
  expect(answerCall?.observations).not.toContain('SECRET_PII_JOHN_DOE_42');
  expect(state.calls.some((c) => c.leakedSecretInput)).toBe(false);

  // 5. Verify Export v2 archive keeps static milestones and excludes dynamic input text and ephemeral snapshot bytes.
  await page.goto(`/studies/${studyId}/files`);
  const downloadBtn = page.getByRole('button', { name: 'Download study archive', exact: true });
  await expect(downloadBtn).toBeEnabled();
  const downloaded = page.waitForEvent('download');
  await downloadBtn.click();
  const download = await downloaded;
  expect(await download.failure()).toBeNull();
  const zip = await JSZip.loadAsync(await readFile((await download.path())!));

  const jsonlRaw = await zip.file('interviews.jsonl')!.async('string');
  expect(jsonlRaw).not.toContain('SECRET_PII_JOHN_DOE_42');
  expect(jsonlRaw).not.toContain('data:image/');
  const record = JSON.parse(jsonlRaw.trim().split('\n')[0]) as {
    stimulusEvents: Array<{ kind: string; label: string }>;
  };
  expect(record.stimulusEvents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'ready', label: 'Opened prototype' }),
      expect.objectContaining({ kind: 'action', label: 'Pressed button "Continue checkout"' }),
      expect.objectContaining({ kind: 'custom', label: 'Pointed to button "Continue checkout"' }),
    ]),
  );

  expect(errors).toEqual([]);
});
