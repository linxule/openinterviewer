// Cloudflare production-artifact 6.0 reading controls: HTTP 5xx recovery-required
// settlement, concurrent retry deduplication across tabs, lost RPC reply recovery,
// and maintenance hold behaviour.
import { expect, test, type Page } from '@playwright/test';
import { INSIGHT } from './fixtureData.mjs';
import {
  closeParticipant,
  control,
  count,
  createStudy,
  expectFocusRing,
  fixtureState,
  generateLink,
  participantCompletes,
  pressUntilFocused,
  rpcCall,
} from './journey';

const RECOVERY_STATE_COPY = 'It is not known whether the last reading ran. Nothing was added.';
const FAILED_STATE_COPY = 'The last reading failed. Nothing was added.';
const HELD_COPY = 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.';
const UNCONFIRMED_COPY = 'We couldn’t confirm whether a reading was asked for.';

async function setMaintenance(page: Page, next: 'open' | 'draining' | 'frozen'): Promise<void> {
  const call = (method: 'GET' | 'POST', path: string, body?: object) => page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(path, {
        method,
        cache: 'no-store',
        headers: {
          'x-oi-e2e-operator': '1',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json() };
    },
    { method, path, body },
  );
  const stepTo = async (target: 'open' | 'draining' | 'frozen') => {
    const status = await call('GET', '/api/operator/status');
    expect(status.status).toBe(200);
    const { state, version } = status.body.maintenance as { state: string; version: number };
    if (state === target) return;
    const moved = await call('POST', '/api/operator/maintenance', { expectedState: state, expectedVersion: version, nextState: target });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ status: 'transitioned', state: target });
  };
  const initial = await call('GET', '/api/operator/status');
  expect(initial.status).toBe(200);
  const current = (initial.body.maintenance as { state: string }).state;
  if (current === 'open' && next === 'frozen') {
    await stepTo('draining');
  }
  await stepTo(next);
}

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('a reading 5xx after start settles as recovery-required without automatic retry; one keyboard retry makes one more provider request', async ({ page, browser, request }) => {
  const { studyId } = await createStudy(page);
  const linkPath = await generateLink(page, studyId);

  await control(request, 'server-error-next-reading');
  await closeParticipant(await participantCompletes(browser, linkPath));
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);
  expect((await fixtureState(request)).calls.filter((call) => call.operation === 'reading').map((call) => call.status)).toEqual([500]);

  await page.goto(`/studies/${studyId}/interviews/1`);
  await expect(page.getByText(RECOVERY_STATE_COPY)).toBeVisible();
  await expect(page.getByText('Synthetic server error')).toHaveCount(0);

  // Reloading never triggers an automatic retry.
  await page.reload();
  await expect(page.getByText(RECOVERY_STATE_COPY)).toBeVisible();
  expect(await count(request, 'reading')).toBe(1);

  const getReading = page.getByRole('button', { name: 'Get a new reading', exact: true });
  await pressUntilFocused(page, getReading);
  await expectFocusRing(getReading);
  await page.keyboard.press('Space');

  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(2);
  await expect.poll(async () => {
    const checkForIt = page.getByRole('button', { name: 'Check for it', exact: true });
    if (await checkForIt.isVisible()) await checkForIt.click();
    return await page.getByText(INSIGHT, { exact: true }).isVisible();
  }, { timeout: 30_000 }).toBe(true);

  const state = await fixtureState(request);
  expect(state.refused).toEqual([]);
  expect(state.calls.filter((call) => call.operation === 'reading').map((call) => call.status)).toEqual([500, 200]);
});

test('two tabs requesting a reading concurrently, a held workspace, and a lost reply allocate only one active generation', async ({ page, browser, request }) => {
  const { studyId } = await createStudy(page);
  const linkPath = await generateLink(page, studyId);

  await control(request, 'fail-next-reading');
  await closeParticipant(await participantCompletes(browser, linkPath));
  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(1);

  const interviewUrl = `/studies/${studyId}/interviews/1`;
  await page.goto(interviewUrl);
  await expect(page.getByText(FAILED_STATE_COPY)).toBeVisible();

  // While workspace is frozen, requesting a reading is held cleanly and makes no provider call.
  await setMaintenance(page, 'frozen');
  try {
    await page.getByRole('button', { name: 'Get a new reading', exact: true }).click();
    await expect(page.getByText(HELD_COPY).first()).toBeVisible();
    expect(await count(request, 'reading')).toBe(1);
  } finally {
    await setMaintenance(page, 'open');
  }

  // Two tabs click "Get a new reading" at once while the first reply is lost at the proxy.
  await control(request, 'hold-reading');
  await control(request, 'lose-next-rpc-reply');
  const secondTab = await page.context().newPage();
  await secondTab.goto(interviewUrl);
  await expect(secondTab.getByText(FAILED_STATE_COPY)).toBeVisible();

  await Promise.all([
    page.getByRole('button', { name: 'Get a new reading', exact: true }).click(),
    secondTab.getByRole('button', { name: 'Get a new reading', exact: true }).click(),
  ]);

  await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(2);
  // One of the tabs received the synthetic lost reply and offers "Check".
  const checkBtn = page.getByRole('button', { name: 'Check', exact: true });
  const secondCheckBtn = secondTab.getByRole('button', { name: 'Check', exact: true });
  if (await checkBtn.isVisible()) {
    await expect(page.getByText(UNCONFIRMED_COPY).first()).toBeVisible();
    await checkBtn.click();
  } else if (await secondCheckBtn.isVisible()) {
    await expect(secondTab.getByText(UNCONFIRMED_COPY).first()).toBeVisible();
    await secondCheckBtn.click();
  }

  await control(request, 'release-reading');
  const listed = await rpcCall<{ interviews: Array<{ id: string }> }>(page, 'listInterviews', { studyId });
  const interviewId = listed.interviews[0].id;
  await expect.poll(async () => {
    const r = await rpcCall<{ readings: Array<{ state: string }> }>(page, 'listReadings', { interviewId });
    return r.readings.at(-1)?.state;
  }, { timeout: 30_000 }).toBe('complete');
  await page.reload();
  await expect(page.getByText(INSIGHT, { exact: true })).toBeVisible();
  await secondTab.close();

  const state = await fixtureState(request);
  expect(state.refused).toEqual([]);
  expect(state.calls.filter((call) => call.operation === 'reading')).toHaveLength(2);
});
