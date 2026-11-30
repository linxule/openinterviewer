#!/usr/bin/env node
// Screenshots of the development-only Overview page (src/app/dev/overview) at
// 1280 and 375 pixels wide, in Paper and Night, on its synthetic studies, with
// the Playwright the repository already installs. Each study is shown as its
// owner, an editor and a reader; the day-10 study is also shown after each
// thing a person does on it. It starts `next dev` on its own port and stops it
// when done. `next dev` adds its agent-rules block to AGENTS.md when it
// starts; restore that file afterwards if it is not meant to change.
//
//   node scripts/dev/overview-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/overview-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3292);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];
const FIXTURES = ['day1', 'day10', 'day60', 'paused'];
const ROLES = ['owner', 'editor', 'reader'];

const links = (page) => page.getByRole('region', { name: 'Participant links' });

/** What a person does on the day-10 study, as its owner, before the picture is taken. */
const ACTS = [
  {
    name: 'day10-end-asked',
    async act(page) {
      await page.getByRole('button', { name: 'End all interviews now' }).click();
      await page.getByRole('group', { name: 'End all interviews in progress now?' }).waitFor();
    },
  },
  {
    name: 'day10-end-reported',
    async act(page) {
      await page.getByRole('button', { name: 'End all interviews now' }).click();
      await page.getByRole('button', { name: 'End them now' }).click();
      await page.getByText(/^Ended 3/).waitFor();
    },
  },
  {
    name: 'day10-paused-now',
    async act(page) {
      await page.getByRole('button', { name: 'Pause new interviews' }).click();
      await page.getByRole('button', { name: 'Take participants again' }).waitFor();
    },
  },
  {
    name: 'day10-link-form',
    async act(page) {
      await links(page).getByRole('button', { name: 'Make a link' }).click();
      await links(page).getByRole('textbox', { name: 'Name' }).fill('Panel B');
      await links(page).locator('label', { hasText: 'After 30 days' }).click();
    },
  },
  {
    name: 'day10-link-made',
    async act(page) {
      await links(page).getByRole('button', { name: 'Make a link' }).click();
      await links(page).getByRole('textbox', { name: 'Name' }).fill('Panel B');
      await links(page).locator('label', { hasText: 'After 30 days' }).click();
      await links(page).getByRole('button', { name: 'Make link' }).click();
      await links(page).getByRole('button', { name: 'Copy link' }).click();
      await links(page).getByText('Copied.').waitFor();
    },
  },
  {
    name: 'day10-revoke-asked',
    async act(page) {
      await links(page).getByRole('listitem').filter({ hasText: 'Panel A' }).getByRole('button', { name: 'Revoke' }).click();
      await links(page).getByRole('group', { name: 'Revoke Panel A?' }).waitFor();
    },
  },
  {
    name: 'day10-revoke-reported',
    async act(page) {
      await links(page).getByRole('listitem').filter({ hasText: 'Panel A' }).getByRole('button', { name: 'Revoke' }).click();
      await links(page).getByRole('button', { name: 'Revoke Panel A' }).click();
      await links(page).getByText(/^Revoked Panel A\./).waitFor();
    },
  },
];

const SHOTS = [
  ...FIXTURES.flatMap((fixture) => ROLES.map((role) => ({ name: `${fixture}-${role}`, path: `/dev/overview?fixture=${fixture}&as=${role}` }))),
  ...ACTS.map((shot) => ({ ...shot, path: '/dev/overview?fixture=day10&as=owner' })),
];

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/overview`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/overview in time');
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
          permissions: ['clipboard-write'],
        });
        await context.addInitScript((value) => localStorage.setItem('oi-theme', value), theme);
        for (const shot of SHOTS) {
          const page = await context.newPage();
          await page.goto(`${origin}${shot.path}`);
          // Next's development overlay is not part of the page: keep it out of clicks and pictures.
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
          await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
          await page.getByText(/in progress/).first().waitFor();
          await page.evaluate(() => document.fonts.ready);
          if (shot.act) await shot.act(page);
          else await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          const file = path.join(out, `${shot.name}-${width}-${theme}.png`);
          await page.screenshot({ path: file, fullPage: true });
          console.log(file);
          await page.close();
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
