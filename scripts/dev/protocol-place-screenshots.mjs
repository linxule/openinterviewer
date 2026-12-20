#!/usr/bin/env node
// Screenshots of the development-only Protocol page (src/app/dev/protocol) at
// 1280 and 375 pixels wide, in Paper and Night, on its synthetic studies, with
// the Playwright the repository already installs. It starts `next dev` on its
// own port and stops it when done. Nothing here calls a provider: "Try it" on
// that page is scripted. The two-tab walk opens two tabs of one browser on one
// study and fails if a tab shows the other's draft.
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
const port = Number(portArg ?? 3297);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];

const region = (page, name) => page.getByRole('region', { name, exact: true });

async function rewriteFirstQuestion(page, words) {
  const openGuide = page.getByRole('button', { name: 'Change Interview guide' });
  if (await openGuide.count()) await openGuide.click();
  await region(page, '1. Interview guide').getByRole('button', { name: /How did you first come to use/ }).click();
  await page.getByRole('textbox', { name: 'What to ask' }).fill(words);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
}

/** Each shot: a page, and what a person does on it before the picture is taken. */
const SHOTS = [
  { name: 'new-owner', path: '?fixture=new&as=owner' },
  ...['day1', 'day10', 'day60'].flatMap((fixture) =>
    ['owner', 'editor', 'reader'].map((viewer) => ({ name: `${fixture}-${viewer}`, path: `?fixture=${fixture}&as=${viewer}` }))),
  {
    name: 'day10-french-missing',
    path: '?fixture=day10&as=owner',
    async act(page) {
      await page.getByRole('button', { name: 'Change Participant consent and ending' }).click();
      const consent = region(page, 'Consent page');
      await consent.getByRole('radio', { name: 'French' }).check({ force: true });
      await consent.getByRole('button', { name: /Cette étude demande/ }).first().click();
      await consent.getByRole('textbox', { name: /^Block text/ }).fill('');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Add French text for/).waitFor();
    },
  },
  {
    name: 'day10-someone-saved-first',
    path: '?fixture=day10&as=owner&someone-first',
    async act(page) {
      await rewriteFirstQuestion(page, 'When did an AI tool first come into one of your lessons?');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Ben Okafor saved version 4 while you were editing/).waitFor();
    },
  },
  {
    name: 'day10-settings-open',
    path: '?fixture=day10&as=editor',
    async act(page) {
      await page.getByRole('button', { name: 'Change Live AI interviewer' }).click();
      await page.getByRole('button', { name: 'Change, interviewer model' }).click();
    },
  },
  {
    name: 'day10-try-it',
    path: '?fixture=day10&as=owner',
    async act(page) {
      await page.getByRole('button', { name: 'Try interview' }).first().click();
      await page.getByRole('button', { name: /I consent/ }).click();
      await page.getByRole('log').getByText(/./).first().waitFor();
      await page.getByRole('textbox').fill('I teach chemistry. A colleague showed me how she used it to write practice questions.');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('The interviewer is replying…').waitFor({ state: 'detached' });
    },
  },
  {
    name: 'day60-versions',
    path: '?fixture=day60&as=editor',
    async act(page) {
      await page.getByRole('button', { name: 'Show Versions' }).click();
      await page.getByRole('link', { name: /^Version 1/ }).waitFor();
      await page.getByText(/saved by Ana Silva/).first().waitFor();
    },
  },
  {
    name: 'day60-version-3',
    path: '?fixture=day60&as=reader&version=3',
    async act(page) {
      await page.getByText('An earlier version stays as it was saved', { exact: false }).waitFor();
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

async function prepare(page) {
  // A page with unsaved changes asks before it unloads; the walk's reload means it.
  if (!page.listenerCount('dialog')) page.on('dialog', (dialog) => void dialog.accept());
  // Next's development overlay is not part of the page: keep it out of clicks and pictures.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await page.getByRole('heading', { level: 1 }).waitFor();
}

async function picture(page, name) {
  // A full-page picture freezes the sticky save bar where the first screen ends, over the words;
  // put it at the end of the page, where a reader of the picture looks for it.
  await page.addStyleTag({ content: '.sticky.bottom-0 { position: static !important; }' });
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log(file);
}

/**
 * Two tabs of one browser, one person, one study from the same version. Each
 * keeps its own draft through a reload; the second to save is told the person
 * saved in another tab, and sees both texts.
 */
async function twoTabs(context, suffix) {
  const run = `two-tabs-${suffix}-${Date.now()}`;
  const address = `${origin}/dev/protocol?fixture=day10&as=editor&run=${run}`;
  const a = await context.newPage();
  const b = await context.newPage();
  for (const tab of [a, b]) {
    await tab.goto(address);
    await prepare(tab);
  }
  await a.getByRole('button', { name: 'Change Participant consent and ending' }).click();
  const consentA = region(a, 'Consent page');
  await consentA.getByRole('button', { name: /This study asks secondary teachers/ }).click();
  await consentA.getByRole('textbox', { name: /^Block text/ }).fill('Written in tab A: this study asks teachers about AI in lessons.');
  await a.getByRole('button', { name: 'Done', exact: true }).click();
  await rewriteFirstQuestion(b, 'Written in tab B: when did AI first come into a lesson?');

  await b.reload();
  await prepare(b);
  await b.getByText(/Restored your unsaved changes/).waitFor();
  await b.getByRole('button', { name: 'Change Participant consent and ending' }).click();
  if (await region(b, 'Consent page').getByText('Written in tab A', { exact: false }).count()) throw new Error('tab B shows tab A’s draft');
  await region(b, '1. Interview guide').getByText('Written in tab B', { exact: false }).waitFor();

  await a.getByRole('button', { name: 'Save' }).click();
  await a.getByText(/^Saved as version 4\./).waitFor();
  await b.getByRole('button', { name: 'Save' }).click();
  await b.getByText(/You saved version 4 in another tab/).waitFor();
  await picture(b, `day10-two-tabs-${suffix}`);
  await a.close();
  await b.close();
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
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, deviceScaleFactor: width === 375 ? 2 : 1 });
        await context.addInitScript((choice) => { try { localStorage.setItem('oi-theme', choice); } catch { /* none */ } }, theme);
        for (const shot of SHOTS) {
          const page = await context.newPage();
          await page.goto(`${origin}/dev/protocol${shot.path}`);
          await prepare(page);
          if (shot.act) await shot.act(page);
          await picture(page, `${shot.name}-${width}-${theme}`);
          await page.close();
        }
        await twoTabs(context, `${width}-${theme}`);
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
