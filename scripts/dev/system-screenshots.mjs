#!/usr/bin/env node
// Screenshots of the development-only design-system specimen (src/app/dev/system)
// at 1280 and 375 pixels wide, in Paper and Night, with the Playwright the
// repository already installs. One picture per section: the parts, and the
// three composed screens. It starts `next dev` on its own port and stops it
// when done. Night is set the way a person sets it: the remembered choice in
// this browser's storage, applied by the page before its first paint.
//
//   node scripts/dev/system-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/system-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3291);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];
const SECTIONS = ['parts', 'protocol', 'interview', 'overview'];

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/system`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/system in time');
}

await mkdir(out, { recursive: true });
const server = spawn(path.resolve('node_modules/.bin/next'), ['dev', '--port', String(port)], {
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: true,
});
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);

let failed = false;
try {
  await waitForServer(server);
  const browser = await chromium.launch();
  try {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        const context = await browser.newContext({
          viewport: { width, height: width === 375 ? 812 : 900 },
          deviceScaleFactor: width === 375 ? 2 : 1,
          reducedMotion: 'reduce',
        });
        await context.addInitScript((value) => localStorage.setItem('oi-theme', value), theme);
        const page = await context.newPage();
        await page.goto(`${origin}/dev/system`);
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; } [data-save-bar], .sticky { position: static !important; }' });
        await page.getByRole('heading', { name: 'The design system', level: 1 }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        for (const section of SECTIONS) {
          const file = path.join(out, `${section}-${width}-${theme}.png`);
          await page.locator(`#${section}`).screenshot({ path: file });
          console.log(file);
        }
        await context.close();
      }
    }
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
