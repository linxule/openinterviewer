import { expect, test } from '@playwright/test';

test.describe('Cloudflare artifact smoke (6.0)', () => {
  test('public pages render, /login redirects to /studies, removed 5.x surfaces are absent, and unauthenticated requests are refused', async ({ page, browser, baseURL }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/OpenInterviewer/i);
    const demo = await page.goto('/demo');
    await expect(page.locator('main')).toBeVisible();
    // Pages leave the Worker marked no-transform, so the edge adds no script to them.
    expect((await demo!.allHeaders())['cache-control']).toMatch(/(?:^|,)\s*no-transform\s*(?:,|$)/);
    await page.goto('/self-host');
    await expect(page.locator('main')).toBeVisible();

    // A visitor who is not signed in reaches only the paths Cloudflare Access
    // leaves public (scripts/cloudflare/installer/access.mjs); the icon is one of them.
    const icon = await page.locator('link[rel="icon"]').getAttribute('href');
    expect(icon).toMatch(/^\/_next\/static\//);
    expect((await page.request.get(icon!)).status()).toBe(200);

    const dashboard = await page.goto('/dashboard');
    expect(dashboard?.status()).toBe(404);

    // Anonymous browser context (no Access assertion): Worker proxy refuses with 401.
    const anonContext = await browser.newContext();
    await anonContext.addCookies([{ name: 'oi-e2e-anon', value: '1', url: baseURL! }]);
    const anonPage = await anonContext.newPage();
    const anonResponse = await anonPage.goto('/studies');
    expect(anonResponse?.status()).toBe(401);
    await anonContext.close();

    // Service-token context on a researcher page: Worker proxy refuses with 403.
    const serviceContext = await browser.newContext();
    await serviceContext.addCookies([{ name: 'oi-e2e-service', value: '1', url: baseURL! }]);
    const servicePage = await serviceContext.newPage();
    const serviceResponse = await servicePage.goto('/studies');
    expect(serviceResponse?.status()).toBe(403);
    await serviceContext.close();
  });

  test('researcher verified via Cloudflare Access RS256 assertion reaches Studies and Installation', async ({ page, request }) => {
    await page.goto('/login');
    await expect(page).toHaveURL(/\/studies$/);
    await expect(page.getByRole('heading', { name: 'Studies', level: 1 })).toBeVisible();

    await page.goto('/installation');
    await expect(page.getByRole('heading', { name: 'Installation', level: 1 })).toBeVisible();

    const state = await (await request.get('/__fixture/state')).json();
    expect(state.refused).toEqual([]);
  });
});
