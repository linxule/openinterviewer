import { expect, test } from '@playwright/test';
import { control, fixtureState } from './journey';

test.use({ viewport: { width: 375, height: 812 } });

type DemoWindow = Window & { demoStorageCalls?: string[] };

test('both sides of the public demo stay keyless and reset on reload', async ({ page, request, baseURL }) => {
  await control(request, 'reset');
  const appOrigin = new URL(baseURL!).origin;
  const apiRequests: string[] = [];
  const externalRequests: string[] = [];
  const routeRequests: string[] = [];
  page.on('request', (sent) => {
    const url = new URL(sent.url());
    if (url.origin === appOrigin) {
      if (/^\/(p\/)?api\//.test(url.pathname)) apiRequests.push(`${sent.method()} ${url.pathname}`);
      if (sent.headers().rsc === '1' || url.searchParams.has('_rsc') || (sent.isNavigationRequest() && url.pathname !== '/demo')) {
        routeRequests.push(`${sent.method()} ${url.pathname}`);
      }
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      externalRequests.push(`${sent.method()} ${url.origin}${url.pathname}`);
    }
  });
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as DemoWindow).demoStorageCalls = calls;
    for (const name of ['getItem', 'setItem', 'removeItem', 'clear'] as const) {
      const storageMethod = Storage.prototype[name];
      Object.defineProperty(Storage.prototype, name, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          calls.push(name);
          return Reflect.apply(storageMethod, this, args);
        },
      });
    }
  });

  await page.goto('/demo');
  const studyNav = page.getByRole('navigation', { name: 'Study' });
  const place = (name: string) => studyNav.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Demo disclosure' })).toContainText('Maya is fictional');
  await page.getByTestId('demo-start').click();
  await expect(page.getByRole('heading', { name: 'Reading lists people actually return to' })).toBeFocused();
  await page.getByText('Español', { exact: true }).click();
  await expect(page.getByTestId('demo-consent-accept')).toHaveText('Acepto — iniciar la entrevista');
  await page.getByText('English', { exact: true }).click();
  await page.getByTestId('demo-consent-accept').click();
  await expect(page.getByRole('group', { name: 'Choose Maya’s answer' })).toBeFocused();

  await expect(page.getByTestId('demo-progress')).toContainText('Question 1 of 3');
  await page.getByTestId('demo-choice-project').click();
  await expect(page.getByRole('log')).toContainText('You saved it for a specific future use');
  await page.getByTestId('demo-side-researcher').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeFocused();
  await expect(page.getByText(/3 complete/)).toBeVisible();
  await page.getByTestId('demo-side-participant').click();
  await expect(page.getByTestId('demo-progress')).toContainText('Question 2 of 3');

  await page.getByTestId('demo-choice-project-context-lost').click();
  await expect(page.getByRole('log')).toContainText('The reason for saving had faded');
  await page.getByTestId('demo-choice-project-own-note').click();
  await expect(page.getByTestId('demo-message-ai')).toHaveCount(4);
  await expect(page.getByTestId('demo-progress')).toContainText('Interview complete');
  await page.getByTestId('demo-view-insight').click();

  await expect(page.getByRole('heading', { level: 1, name: 'Interview 4' })).toBeFocused();
  await expect(page.getByTestId('demo-insight-disclosure')).toContainText('No model analyzed Maya');
  await expect(page.getByRole('heading', { name: 'Lost context creates re-entry work' })).toBeVisible();
  const citation = page.getByRole('button', { name: 't.4', exact: true });
  await expect(citation).toHaveAttribute('aria-expanded', 'true');
  await citation.press('Escape');
  await expect(citation).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Trace in transcript' }).click();
  const traced = page.getByTestId('demo-evidence-turn');
  await expect(traced.locator('.trace-draw')).toBeInViewport();
  await expect(traced).toBeFocused();

  await page.getByTestId('demo-side-participant').click();
  await page.getByTestId('demo-finish-complete').click();
  await expect(page.getByText('4f8a2c91')).toBeVisible();
  await page.getByTestId('demo-thankyou-researcher').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Interview 4' })).toBeFocused();
  await page.getByRole('button', { name: 'Keep suggestion' }).click();
  await expect(page.getByRole('button', { name: 'Undo keep' })).toBeFocused();

  await place('Overview');
  await expect(page.getByText(/4 complete/)).toBeVisible();
  await page.getByRole('button', { name: 'Create participant link' }).click();
  await expect(page.getByLabel('Address of Reader panel 2')).toHaveValue(/^https:\/\/demo\.example\/p\//);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Create participant link' })).toBeFocused();

  await place('Protocol');
  const researcher = page.locator('[data-researcher-scope]');
  const preview = page.getByRole('region', { name: 'What a participant reads' });
  await page.getByRole('button', { name: 'Night' }).click();
  await expect(researcher).toHaveAttribute('data-theme', 'night');
  await expect(researcher.locator('[data-surface="sheet"]').first()).toHaveCSS('background-color', 'rgb(14, 14, 14)');
  await expect(preview).toHaveAttribute('data-theme', 'paper');
  await expect(preview).toHaveCSS('color-scheme', 'light');
  await page.getByRole('button', { name: /block 1 of 3,\s*this study asks/i }).click();
  const clause = 'We are studying how people find a saved article again.';
  await page.getByRole('textbox', { name: 'Consent clause 1' }).fill(clause);
  await expect(preview).toContainText(clause);
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Saved as version 2.')).toBeFocused();

  await place('Interviews');
  await page.getByRole('searchbox', { name: 'Search interviews' }).fill('4f8a2c91');
  const kept = page.getByRole('list', { name: 'Kept interviews' });
  await expect(kept.getByRole('button')).toHaveCount(1);

  await place('Analysis');
  await expect(page.getByText('Supporting passages from 3 of 4 interviews')).toBeVisible();
  const matrix = page.getByRole('table', { name: 'Code-by-interview matrix' });
  await expect(matrix.getByRole('row', { name: /Intent at save time/ }).getByRole('cell').last()).toHaveText('1');
  expect(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(true);

  await place('Files');
  await expect(page.getByLabel('transcripts.md preview')).toContainText('4f8a2c91');
  await page.getByText('passages.csv', { exact: true }).click();
  await expect(page.getByLabel('passages.csv preview')).toContainText('Intent at save time');
  await page.getByText('consent-en.md', { exact: true }).click();
  await expect(page.getByLabel('consent-en.md preview')).toContainText(clause);
  await expect(page.locator('svg')).toHaveCount(0);
  expect(await page.evaluate(() => (window as DemoWindow).demoStorageCalls)).toEqual([]);

  await page.reload();
  await expect(page.getByTestId('demo-start')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toHaveCount(0);
  await page.getByTestId('demo-open-researcher').click();
  await expect(page.getByText('Version 1')).toBeVisible();
  await expect(page.getByText(/3 complete/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('oi-theme'))).toBeNull();

  expect(apiRequests).toEqual([]);
  expect(externalRequests).toEqual([]);
  expect(routeRequests).toEqual([]);
  const state = await fixtureState(request);
  expect(state.inbound).toEqual([]);
  expect(state.calls).toEqual([]);
  expect(state.refused).toEqual([]);

  // Positive control: the fixture sees an API call when the browser lane makes one.
  expect((await request.get('/api/health/ready')).status()).toBe(200);
  expect((await fixtureState(request)).inbound).toEqual(['GET /api/health/ready']);
});
