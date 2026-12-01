import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Cloudflare production-artifact browser lane. Requires
// `npm run build:cloudflare` first; the server runs that artifact in local
// workerd with real Durable Object storage, alarms and Queue consumption.
// Playwright resolves paths and the server's working directory from this
// file's directory, so each is given from the repository root.
const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.PLAYWRIGHT_CLOUDFLARE_PORT || 3200);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: '.',
  outputDir: path.join(ROOT, 'test-results/cloudflare'),
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  timeout: 180_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: path.join(ROOT, 'playwright-report-cloudflare') }]],
  use: {
    baseURL: BASE_URL,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'cloudflare-artifact', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node tests/e2e-cloudflare/server.mjs ${PORT}`,
    cwd: ROOT,
    url: `${BASE_URL}/api/health/ready`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
  },
});
