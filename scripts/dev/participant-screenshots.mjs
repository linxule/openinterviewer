#!/usr/bin/env node
// Screenshots of the development-only participant page (src/app/dev/participant):
// every screen and state of the participant's pages on a synthetic study and a
// scripted store, in English and French, at 375 and then 1280 pixels wide,
// with the Playwright the repository already installs. It starts `next dev`
// on its own port and stops it when done. Nothing here calls a provider.
// `next dev` adds its agent-rules block to AGENTS.md when it starts; restore
// that file afterwards if it is not meant to change.
//
//   node scripts/dev/participant-screenshots.mjs <output directory> [port] [screen…]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg, ...only] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/participant-screenshots.mjs <output directory> [port] [screen…]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3305);
const origin = `http://localhost:${port}`;
const WIDTHS = [375, 1280];
const LANGUAGES = ['en', 'fr'];

const WORDS = {
  en: { finish: 'Finish', leave: 'Leave and delete', answer: 'Half of them wanted to argue with it. I had not planned for that.', thought: 'And one more thing' },
  fr: { finish: 'Terminer', leave: 'Quitter et supprimer', answer: 'La moitié d’entre eux voulait le contredire. Je ne l’avais pas prévu.', thought: 'Et encore une chose' },
};

const accept = (page) => page.locator('main button').last();
const box = (page) => page.getByRole('textbox');
async function say(page, language) {
  await box(page).fill(WORDS[language].answer);
  await page.locator('button[type=submit]').click();
}
const alert = (page) => page.locator('main [role=alert]').first().waitFor();
const heading = (page) => page.locator('main h1').waitFor();

/** Each screen of the page, and what a participant does on it before the picture is taken. */
const SHOTS = {
  'link-not-found': heading,
  'link-expired': heading,
  'link-revoked': heading,
  'link-paused': heading,
  'link-unavailable': heading,
  consent: heading,
  'consent-read-again': async (page) => {
    await heading(page);
    await accept(page).click();
    await page.locator('main [role=status]').first().waitFor();
  },
  'consent-could-not-start': async (page) => {
    await heading(page);
    await accept(page).click();
    await alert(page);
  },
  resume: heading,
  'resume-closed': heading,
  opening: (page) => page.locator('[role=log] [role=status]').waitFor(),
  'no-opening': alert,
  'first-answer': heading,
  conversation: heading,
  sending: async (page, language) => {
    await say(page, language);
    await page.locator('[role=log] [role=status]').waitFor();
  },
  retrying: say,
  'not-sent': async (page, language) => {
    await say(page, language);
    // The three redeliveries, 2, 5 and 15 seconds apart, are used up.
    await page.locator('[role=log] button').waitFor({ timeout: 40_000 });
  },
  'no-reply': async (page, language) => {
    await say(page, language);
    await alert(page);
  },
  limited: async (page, language) => {
    await say(page, language);
    await page.locator('main [role=status]').first().waitFor();
  },
  full: async (page, language) => {
    await say(page, language);
    await box(page).waitFor({ state: 'detached' });
  },
  'over-limit': async (page) => {
    await box(page).fill('I had not planned for that. '.repeat(715));
    await page.locator('button[type=submit]:disabled').waitFor();
  },
  'finish-confirm': async (page, language) => {
    await box(page).fill(WORDS[language].thought);
    await page.getByRole('button', { name: WORDS[language].finish, exact: true }).click();
  },
  'leave-confirm': (page, language) => page.getByRole('button', { name: WORDS[language].leave, exact: true }).click(),
  voice: heading,
  'ended-complete': heading,
  'ended-kept-unfinished': heading,
  'ended-not-kept': heading,
  'ended-lapsed': heading,
  'ended-deleted': heading,
  'not-open': heading,
  unavailable: alert,
  // The whole way through: the link, the consent page, three answers and the ending.
  walk: async (page, language) => {
    await heading(page);
    await accept(page).click();
    await box(page).waitFor();
    for (let answers = 0; answers < 3; answers += 1) {
      await page.locator('[role=log] [role=status]').waitFor({ state: 'detached' });
      await say(page, language);
    }
    await box(page).waitFor({ state: 'detached' });
    await heading(page);
  },
};

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/participant`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/participant in time');
}

const unknown = only.filter((name) => !(name in SHOTS));
if (unknown.length) {
  console.error(`no such screen: ${unknown.join(', ')}`);
  process.exit(2);
}
const names = only.length ? only : Object.keys(SHOTS);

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
      for (const name of names) {
        for (const language of LANGUAGES) {
          const page = await context.newPage();
          try {
            await page.goto(`${origin}/dev/participant?screen=${name}&lang=${language}`);
            // Next's development overlay is not part of the page: keep it out of clicks and pictures.
            await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
            await page.locator('main').first().waitFor();
            await SHOTS[name](page, language);
            await page.waitForTimeout(300);
            const file = path.join(out, `${name}-${language}-${width}.png`);
            await page.screenshot({ path: file, fullPage: true });
            console.log(file);
          } catch (error) {
            failed = true;
            console.error(`${name} ${language} ${width}:`, error);
          }
          await page.close();
        }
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
