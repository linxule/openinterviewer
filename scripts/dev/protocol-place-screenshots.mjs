#!/usr/bin/env node
// Screenshots of the development-only Protocol page (src/app/dev/protocol) at
// 1280 and 375 pixels wide, on its synthetic studies, with the Playwright the
// repository already installs. It starts `next dev` on its own port and stops
// it when done. Nothing here calls a provider: "Try it" on that page is scripted.
// `next dev` adds its agent-rules block to AGENTS.md when it starts; restore
// that file afterwards if it is not meant to change.
//
//   node scripts/dev/protocol-place-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/protocol-place-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3290);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];

const consent = (page) => page.getByRole('region', { name: 'Consent page' });

/** Each shot: a page, and what a person does on it before the picture is taken. */
const SHOTS = [
  { name: 'new', path: '/dev/protocol?fixture=new' },
  { name: 'upgraded', path: '/dev/protocol?fixture=upgraded' },
  { name: 'reader', path: '/dev/protocol?fixture=reader' },
  {
    name: 'upgraded-french-missing',
    path: '/dev/protocol?fixture=upgraded',
    async act(page) {
      await consent(page).locator('label', { hasText: /^French$/ }).click();
      await consent(page).getByRole('button', { name: /L’entretien est mené|Cette étude demande/ }).first().click();
      await consent(page).getByRole('textbox', { name: /^Block text/ }).fill('');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Add French text for/).waitFor();
    },
  },
  {
    name: 'someone-saved-first',
    path: '/dev/protocol?fixture=upgraded&someone-first',
    async act(page) {
      await page.getByRole('region', { name: 'Interview guide' }).getByRole('button', { name: /How did you first come to use/ }).click();
      await page.getByRole('textbox', { name: 'What to ask' }).fill('When did an AI tool first come into one of your lessons?');
      await page.getByRole('button', { name: 'Done' }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/saved version 4 while you were editing/).waitFor();
    },
  },
  {
    name: 'try-it',
    path: '/dev/protocol?fixture=upgraded',
    async act(page) {
      await page.getByRole('button', { name: 'Try it' }).click();
      await page.getByRole('button', { name: /I consent/ }).click();
      await page.getByRole('log').getByText(/./).first().waitFor();
      await page.getByRole('textbox').fill('I teach chemistry. A colleague showed me how she used it to write practice questions.');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('The interviewer is replying…').waitFor({ state: 'detached' });
    },
  },
];

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/protocol`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/protocol in time');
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
      const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, deviceScaleFactor: width === 375 ? 2 : 1 });
      for (const shot of SHOTS) {
        const page = await context.newPage();
        await page.goto(`${origin}${shot.path}`);
        // Next's development overlay is not part of the page: keep it out of clicks and pictures.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        await page.getByRole('heading', { name: 'Protocol', level: 1 }).waitFor();
        if (shot.act) await shot.act(page);
        // A full-page picture freezes the sticky save bar where the first screen ends, over the words;
        // put it at the end of the page, where a reader of the picture looks for it.
        await page.addStyleTag({ content: '[data-save-bar] { position: static !important; }' });
        const file = path.join(out, `${shot.name}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(file);
        await page.close();
      }
      await context.close();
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
