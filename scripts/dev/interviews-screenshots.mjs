#!/usr/bin/env node
// Screenshots of the development-only Interviews page (src/app/dev/interviews)
// at 1280 and 375 pixels wide, in Paper and Night, on its synthetic study, with
// the Playwright the repository already installs. The marking shots are made
// the way a person makes them: by keyboard at 1280, by touch at 375. It uses a
// dev server already on the port, or starts `next dev` there and stops it when
// done. Nothing here calls a provider.
//
//   node scripts/dev/interviews-screenshots.mjs <output directory> [port]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/interviews-screenshots.mjs <output directory> [port]');
  process.exit(2);
}
const out = path.resolve(outArg);
const port = Number(portArg ?? 3292);
const origin = `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];

const words = (page, turn) => page.getByRole('listbox', { name: `Words of turn ${turn}` });
const word = (page, turn, text, nth = 0) => words(page, turn).getByRole('option', { name: text, exact: true }).nth(nth);

/** Marks part of turn 4 by keyboard alone: Tab to the action, then arrows, Space and Shift, then a new code. */
async function markByKeyboard(page) {
  const action = page.getByRole('button', { name: 'Mark a passage in turn 4' });
  for (let presses = 0; presses < 200 && !(await action.evaluate((node) => node === document.activeElement)); presses += 1) {
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await words(page, 4).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.getByText('“My mentor uses it for practice questions and handed me a set”').waitFor();
  // Tab from the words: "Whole answer", the code (one stop for the list), then the box for a new one.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Handed down');
}

/** Marks the second "was not sure" of turn 10 by touch: the first word, then the last. */
async function markByTouch(page) {
  await page.getByRole('button', { name: 'Mark a passage in turn 10' }).tap();
  await word(page, 10, 'was', 2).tap();
  await word(page, 10, 'sure', 1).tap();
  await page.getByText('“was not sure”').waitFor();
}

/** Each shot: an address, and what a person does there before the picture is taken. */
const SHOTS = [
  { name: 'list', path: '/dev/interviews?fixture=list' },
  { name: 'list-day1', path: '/dev/interviews?fixture=empty' },
  { name: 'list-day10-reader', path: '/dev/interviews?fixture=early&as=reader' },
  {
    name: 'search-reference',
    path: '/dev/interviews?fixture=list',
    async act(page) {
      await page.getByRole('searchbox').fill('3f9a2c1e');
      await page.keyboard.press('Enter');
      await page.getByText('2 interviews match “3f9a2c1e”.').waitFor();
    },
  },
  {
    name: 'search-words',
    path: '/dev/interviews?fixture=list',
    async act(page) {
      await page.getByRole('searchbox').fill('colleague');
      await page.getByRole('button', { name: 'Search' }).click();
      await page.getByText(/interviews match “colleague”\./).waitFor();
    },
  },
  { name: 'no-reading', path: '/dev/interviews?fixture=no-reading' },
  {
    name: 'no-reading-marking',
    path: '/dev/interviews?fixture=no-reading',
    async act(page, width) {
      if (width === 375) {
        await page.getByRole('button', { name: 'Mark a passage in turn 4' }).tap();
        await word(page, 4, 'My').tap();
        await word(page, 4, 'set').tap();
        await page.getByRole('textbox', { name: 'A new code' }).fill('Handed down');
      } else await markByKeyboard(page);
    },
  },
  {
    name: 'no-reading-marked',
    path: '/dev/interviews?fixture=no-reading',
    async act(page, width) {
      if (width === 375) {
        await page.getByRole('button', { name: 'Mark a passage in turn 4' }).tap();
        await word(page, 4, 'My').tap();
        await word(page, 4, 'set').tap();
        await page.getByRole('textbox', { name: 'A new code' }).fill('Handed down');
        await page.getByRole('button', { name: 'Mark passage' }).tap();
      } else {
        await markByKeyboard(page);
        await page.keyboard.press('Enter');
      }
      const note = page.getByRole('group', { name: /^Passage in turn 4: “My mentor/ });
      // Focus is on the new note, so its controls are open: the keyboard reaches "Memo" from there.
      for (let presses = 0; presses < 6 && !(await note.getByRole('button', { name: 'Memo' }).evaluate((node) => node === document.activeElement)); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await page.keyboard.press('Enter');
      await note.getByRole('textbox', { name: 'Memo' }).fill('The mentor again: compare with interview 3.');
      await note.getByRole('button', { name: 'Save memo' }).click();
      await note.getByText('The mentor again: compare with interview 3.').waitFor();
    },
  },
  { name: 'marked', path: '/dev/interviews?fixture=marked' },
  { name: 'marked-editor', path: '/dev/interviews?fixture=marked&as=editor' },
  { name: 'marked-reader', path: '/dev/interviews?fixture=marked&as=reader' },
  { name: 'no-reading-editor', path: '/dev/interviews?fixture=no-reading&as=editor' },
  { name: 'no-reading-reader', path: '/dev/interviews?fixture=no-reading&as=reader' },
  { name: 'v5-editor', path: '/dev/interviews?fixture=v5&as=editor' },
  { name: 'v5-reader', path: '/dev/interviews?fixture=v5&as=reader' },
  { name: 'list-editor', path: '/dev/interviews?fixture=list&as=editor' },
  { name: 'list-reader', path: '/dev/interviews?fixture=list&as=reader' },
  {
    name: 'marked-repeated-phrase',
    path: '/dev/interviews?fixture=marked',
    act: (page, width) => (width === 375 ? markByTouch(page) : (async () => {
      await page.getByRole('button', { name: 'Mark a passage in turn 10' }).click();
      await word(page, 10, 'was', 2).click();
      await word(page, 10, 'sure', 1).click();
      await page.getByText('“was not sure”').waitFor();
    })()),
  },
  {
    name: 'marked-citation',
    path: '/dev/interviews?fixture=marked',
    async act(page) {
      const index = page.getByRole('region', { name: 'Passages in this interview' });
      await index.getByRole('button', { name: 't.6' }).click();
      await index.getByText('Interview 12 · turn 6').waitFor();
    },
  },
  {
    name: 'marked-change-code',
    path: '/dev/interviews?fixture=marked',
    async act(page) {
      await page.getByRole('group', { name: /^Passage in turn 8/ }).getByRole('button', { name: 'Change' }).click();
      // And a person's own note, opened the way a pointer opens it: by clicking it.
      await page.getByRole('group', { name: /^Passage in turn 10/ }).getByText('Ben Okafor').first().click();
    },
  },
  {
    name: 'marked-delete-memo',
    path: '/dev/interviews?fixture=marked',
    async act(page, width) {
      // Ana's own memo on her own passage: the note opens its controls when she taps or clicks it.
      const note = page.getByRole('group', { name: /^Passage in turn 4: “It was for marking essays/ });
      const press = (target) => (width === 375 ? target.tap() : target.click());
      await press(note.getByText('Origin of use'));
      await press(note.getByRole('button', { name: 'Delete' }));
      await note.getByRole('button', { name: 'Delete memo' }).waitFor();
    },
  },
  { name: 'v5', path: '/dev/interviews?fixture=v5' },
  { name: 'unreadable', path: '/dev/interviews?fixture=unreadable' },
  { name: 'chinese-marking', path: '/dev/interviews/day60/owner/44', act: async (page) => {
    await page.getByRole('button', { name: 'Mark a passage in turn 4' }).click();
    await words(page, 4).getByRole('option').nth(2).click();
    await words(page, 4).getByRole('option').nth(9).click();
  } },
];

async function serving() {
  try {
    return (await fetch(`${origin}/dev/interviews`)).ok;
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
  throw new Error('next dev did not serve /dev/interviews in time');
}

await mkdir(out, { recursive: true });
const only = process.env.SHOTS?.split(',');
let stop = () => {};
if (!(await serving())) {
  const server = spawn(path.resolve('node_modules/.bin/next'), ['dev', '--port', String(port)], {
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  });
  stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already gone */ } };
  process.on('exit', stop);
  await waitForServer(server);
}

let failed = false;
const browser = await chromium.launch();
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
        if (only && !only.includes(shot.name)) continue;
        const page = await context.newPage();
        try {
          await page.goto(`${origin}${shot.path}`);
          // Next's development overlay is not part of the page: keep it out of clicks and pictures.
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
          await page.getByRole('heading', { level: 1 }).waitFor();
          await page.getByRole('list').first().or(page.getByText('No interviews yet.')).or(page.getByText('This interview’s record could not be read.')).first().waitFor();
          await page.evaluate(() => document.fonts.ready);
          if (shot.act) await shot.act(page, width);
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
