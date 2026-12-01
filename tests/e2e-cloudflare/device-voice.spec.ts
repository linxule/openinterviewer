// Device voice stays on the participant's computer: a study with voice off or
// with device voice never calls the installation's transcription route, and a
// browser without the local speech API hides the microphone and still allows
// a typed interview.
import { expect, test } from '@playwright/test';
import { ANSWER, GREETING } from './fixtureData.mjs';
import { control, createStudy, generateLink } from './journey';

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

for (const mode of ['off', 'device'] as const) {
  test(`${mode} voice: a browser without the local speech API hides the mic and allows a typed interview`, async ({ browser, page }) => {
    const { studyId } = await createStudy(page, `Synthetic ${mode} voice study ${Date.now()}`, { voice: mode });
    const linkPath = await generateLink(page, studyId);

    const context = await browser.newContext();
    await context.addInitScript(() => {
      Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
      Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
    });
    const participant = await context.newPage();
    const transcriptionRequests: string[] = [];
    participant.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/transcribe')) transcriptionRequests.push(request.url());
    });

    await participant.goto(linkPath);
    if (mode === 'device') {
      await expect(participant.getByText(/your browser turns your speech into text on this computer/)).toBeVisible();
    }
    await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
    await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();
    await expect(participant.getByRole('button', { name: 'Start voice input' })).toHaveCount(0);
    await participant.getByLabel('Your response', { exact: true }).fill(ANSWER);
    await participant.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(participant.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
    expect(transcriptionRequests).toEqual([]);
    await context.close();
  });
}
