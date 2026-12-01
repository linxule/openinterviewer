#!/usr/bin/env node
// Screenshots of the development-only Files page (src/app/dev/files) at 1280
// and 375 pixels wide, in Paper and Night, for owner and reader roles, using
// the repository's installed Playwright. Starts `next dev` on its own port and
// stops it when done.
//
//   node scripts/dev/files-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/files-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3319);
const origin = `http://localhost:${port}`;

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/files`);
      if (response.ok) return;
    } catch {
      // Waiting for next dev.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/files in time');
}

async function prepare(page) {
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await page.getByRole('heading', { level: 1, name: 'Files' }).waitFor();
  await page.getByText(/Version 3/).waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function capture(browser, { name, query, width, theme, act }) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 900 },
    deviceScaleFactor: width === 375 ? 2 : 1,
    reducedMotion: 'reduce',
  });
  await context.addInitScript((choice) => {
    try {
      localStorage.setItem('oi-theme', choice);
    } catch {
      // Storage unavailable.
    }
  }, theme);
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/dev/files${query}`);
    await prepare(page);
    if (act) await act(page);
    else await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.addStyleTag({ content: '[data-study-bar] { position: static !important; }' });
    const file = path.join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(file);
  } finally {
    await context.close();
  }
}

await mkdir(out, { recursive: true });
const server = spawn(path.resolve('node_modules/.bin/next'), ['dev', '--port', String(port)], {
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: true,
});
const stop = () => {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already exited.
  }
};
process.on('exit', stop);

let failed = false;
try {
  await waitForServer(server);
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  try {
    await capture(browser, {
      name: 'files-owner-1280-paper',
      query: '?fixture=day10&as=owner',
      width: 1280,
      theme: 'paper',
      async act(page) {
        await page.getByRole('button', { name: 'Delete study' }).click();
        await page.getByText(/Delete Classroom AI, spring and its 41 interviews\?/).waitFor();
      },
    });
    await capture(browser, {
      name: 'files-reader-1280-paper',
      query: '?fixture=day10&as=reader',
      width: 1280,
      theme: 'paper',
      async act(page) {
        await page.getByRole('button', { name: 'View Français, version 3' }).click();
        await page.getByRole('region', { name: 'What a participant reads · version 3' }).waitFor();
      },
    });
    await capture(browser, {
      name: 'files-owner-1280-night',
      query: '?fixture=day10&as=owner',
      width: 1280,
      theme: 'night',
      async act(page) {
        await page.getByRole('button', { name: 'View English, version 3' }).click();
        await page.getByRole('region', { name: 'What a participant reads · version 3' }).waitFor();
      },
    });
    await capture(browser, {
      name: 'files-reader-375-paper',
      query: '?fixture=day10&as=reader',
      width: 375,
      theme: 'paper',
    });
  } finally {
    await browser.close();
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  stop();
}
process.exit(failed ? 1 : 0);
