// 6.0 participant link hygiene, sessionStorage resilience, session resumption,
// and Protocol "Try it" practice interview.
import { expect, test } from '@playwright/test';
import { ANSWER, FOLLOWUP, GREETING } from './fixtureData.mjs';
import { control, count, createStudy, fixtureState, generateLink, rpcCall } from './journey';

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('the link code never leaves the link page in a URL query or request header, and the interview handle stays in the URL fragment', async ({ browser, page }) => {
  const { studyId } = await createStudy(page);
  const linkPath = await generateLink(page, studyId);
  const linkCode = linkPath.split('/').pop()!;

  const context = await browser.newContext();
  const participant = await context.newPage();
  const observed: Array<Promise<{ pathname: string; search: string; headers: Record<string, string> }>> = [];
  participant.on('request', (request) => {
    const url = new URL(request.url());
    observed.push(request.allHeaders().then((headers) => ({
      pathname: url.pathname,
      search: url.search,
      headers,
    })));
  });
  const linkDocument = participant.waitForResponse((response) => new URL(response.url()).pathname === linkPath);

  await participant.goto(linkPath);
  const referrerPolicy = (await linkDocument).headers()['referrer-policy'];
  await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();
  expect(new URL(participant.url()).pathname).toBe('/p/interview');
  expect(new URL(participant.url()).hash.length).toBeGreaterThan(1);

  const seen = await Promise.all(observed);
  expect(seen.some((entry) => entry.pathname === '/p/api/enter')).toBe(true);
  // The code is sent in POST /p/api/enter's JSON body only, never in a query string or header.
  const headerLeaks = seen.flatMap((entry) => Object.entries(entry.headers)
    .filter(([, value]) => value.includes(linkCode))
    .map(([name]) => `${entry.pathname} ${name}`));
  expect(headerLeaks).toEqual([]);
  const queryLeaks = seen.filter((entry) => entry.search.includes(linkCode)).map((entry) => entry.pathname);
  expect(queryLeaks).toEqual([]);
  expect(referrerPolicy).toBe('no-referrer');
  await context.close();
});

const STORAGE_FAULTS = {
  unavailable: () => {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    });
  },
  full: () => {
    Storage.prototype.setItem = function setItem() {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
  },
};

for (const [mode, fault] of Object.entries(STORAGE_FAULTS)) {
  test(`a browser with sessionStorage ${mode} still completes an interview from a link without leaking the code`, async ({ browser, page }) => {
    const { studyId } = await createStudy(page);
    const linkPath = await generateLink(page, studyId);
    const linkCode = linkPath.split('/').pop()!;

    const context = await browser.newContext();
    await context.addInitScript(fault);
    const participant = await context.newPage();
    const headerLeaks: string[] = [];
    participant.on('request', (request) => {
      void request.allHeaders().then((headers) => {
        for (const [name, value] of Object.entries(headers)) {
          if (value.includes(linkCode)) headerLeaks.push(`${new URL(request.url()).pathname} ${name}`);
        }
      });
    });

    await participant.goto(linkPath);
    await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
    await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();
    await participant.getByLabel('Your response', { exact: true }).fill(ANSWER);
    await participant.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(participant.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
    expect(headerLeaks).toEqual([]);
    await context.close();
  });
}

test('opening /p/interview without a handle says how to recover, and reopening the link offers to continue an open interview', async ({ browser, page, request }) => {
  await control(request, 'continue-on-answer');
  const { studyId } = await createStudy(page);
  const linkPath = await generateLink(page, studyId);

  const context = await browser.newContext();
  const participant = await context.newPage();
  await participant.goto('/p/interview');
  await expect(participant.getByRole('heading', { name: 'This interview is not open in this browser', exact: true })).toBeVisible();

  await participant.goto(linkPath);
  await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();
  await participant.getByLabel('Your response', { exact: true }).fill(ANSWER);
  await participant.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(participant.getByText(FOLLOWUP, { exact: true })).toBeVisible();

  // Reopen the link in the same browser: the open session is offered to continue.
  await participant.goto(linkPath);
  await participant.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(participant.getByText(ANSWER, { exact: true })).toBeVisible();
  await expect(participant.getByText(FOLLOWUP, { exact: true })).toBeVisible();
  await context.close();
});

test('Interview protocol rehearsal runs a practice interview against the real model route without creating stored interviews or runs', async ({ page, request }) => {
  const { studyId } = await createStudy(page);
  await page.goto(`/studies/${studyId}/interview-protocol`);
  const tryButton = page.getByRole('button', { name: /^Try (it|interview)$/ }).first();
  await tryButton.click();
  await expect(page.getByText('This is a practice interview. It uses the study’s model and won’t appear in Interviews.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(page.getByText(GREETING, { exact: true })).toBeVisible();
  await page.getByLabel('Your response', { exact: true }).fill(ANSWER);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start the practice again', exact: true })).toBeVisible();

  await page.getByRole('button', { name: /^Back to (the )?(interview )?protocol$/i }).click();
  await expect(page.getByRole('button', { name: /^Try (it|interview)$/ }).first()).toBeEnabled();

  expect(await count(request, 'opening')).toBe(1);
  expect(await count(request, 'answer')).toBe(1);
  expect(await count(request, 'reading')).toBe(0);
  const listed = await rpcCall<{ status: string; interviews: unknown[] }>(page, 'listInterviews', { studyId });
  expect(listed).toEqual({ status: 'interviews', interviews: [] });
  expect((await fixtureState(request)).refused).toEqual([]);
});
