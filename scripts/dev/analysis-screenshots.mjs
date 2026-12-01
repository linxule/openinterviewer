#!/usr/bin/env node
// Screenshots of the development-only 6.0 Analysis place (src/app/dev/analysis)
// at 1280 and 375 pixels wide, in Paper and Night, with the installed Playwright.
//
//   node scripts/dev/analysis-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/analysis-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3297);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];

const SHOTS = [
  {
    name: 'analysis',
    path: '/dev/analysis?fixture=day60&as=editor',
    async act(page) {
      // Open one inline citation on the first comparison pattern so the trace + interviewer question show.
      const comparisons = page.getByRole('region', { name: 'Comparisons', exact: true });
      await comparisons.getByRole('button', { name: '3.t4' }).first().click();
      await comparisons.getByText('Interview 3 · turn 4').waitFor();
    },
  },
  {
    name: 'analysis-reader',
    path: '/dev/analysis?fixture=deleted&as=reader',
  },
];

async function serving() {
  try {
    return (await fetch(`${origin}/dev/analysis`)).ok;
  } catch {
    return false;
  }
}

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    if (await serving()) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/analysis in time');
}

await mkdir(out, { recursive: true });
let stop = () => {};
if (!(await serving())) {
  const server = spawn(path.resolve('node_modules/.bin/next'), ['dev', '--port', String(port)], {
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  });
  stop = () => {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      /* already exited */
    }
  };
  process.on('exit', stop);
  await waitForServer(server);
}

let failed = false;
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
try {
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: { width, height: width === 375 ? 812 : 900 },
        deviceScaleFactor: width === 375 ? 2 : 1,
        hasTouch: width === 375,
        isMobile: width === 375,
        reducedMotion: 'reduce',
      });
      await context.addInitScript((value) => localStorage.setItem('oi-theme', value), theme);
      for (const shot of SHOTS) {
        const page = await context.newPage();
        try {
          await page.goto(`${origin}${shot.path}`);
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
          await page.getByRole('heading', { level: 1, name: 'Analysis' }).waitFor();
          await page.getByRole('region', { name: 'Codes', exact: true }).waitFor();
          await page.evaluate(() => document.fonts.ready);
          if (shot.act) {
            await shot.act(page, width);
            await page.evaluate(() => window.scrollTo(0, 0));
          }
          const file = path.join(out, `${shot.name}-${width}-${theme}.png`);
          await page.screenshot({ path: file, fullPage: true });
          console.log(file);
        } catch (error) {
          failed = true;
          console.error(`${shot.name} at ${width} (${theme}):`, error);
        }
        await page.close();
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  stop();
}
process.exit(failed ? 1 : 0);
