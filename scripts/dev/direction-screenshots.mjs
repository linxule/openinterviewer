#!/usr/bin/env node
// Pictures of the design for people to look at: the specimen's parts and
// composed pages, the merged places (Overview, Protocol with the participant's
// page beside it, Interviews with marks) and a few states of them, at 1440 and
// 375 pixels wide, in Paper and Night. It uses the Playwright the
// repository already installs against a dev server that is already running.
//
//   node scripts/dev/direction-screenshots.mjs <output directory> <port> [only]

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, portArg, only] = process.argv.slice(2);
if (!outArg || !portArg) {
  console.error('usage: node scripts/dev/direction-screenshots.mjs <output directory> <port> [only]');
  process.exit(2);
}
const out = path.resolve(outArg);
const origin = `http://localhost:${portArg}`;
const WIDTHS = [1440, 375];
const THEMES = ['paper', 'night'];

const SHOTS = [
  { name: 'interview', path: '/dev/system', section: '#interview' },
  { name: 'parts', path: '/dev/system', section: '#parts' },
  { name: 'studies', path: '/dev/system', section: '#studies' },
  { name: 'participant', path: '/dev/system', section: '#participant' },
  { name: 'specimen-overview', path: '/dev/system', section: '#overview' },
  { name: 'specimen-protocol', path: '/dev/system', section: '#protocol' },
  { name: 'overview', path: '/dev/overview?fixture=day10&as=owner' },
  { name: 'interviews', path: '/dev/interviews?fixture=marked&as=owner' },
  { name: 'interviews-list', path: '/dev/interviews?fixture=list&as=owner' },
  // Halfway down a transcript: the study's head has gone, and the bar at the top says which study this is.
  { name: 'interviews-scrolled', path: '/dev/interviews?fixture=marked&as=owner', viewport: true, scroll: 1400 },
  // Halfway down the protocol: the bar at its foot stays in the window.
  { name: 'protocol-scrolled', path: '/dev/protocol?fixture=day10&as=owner', viewport: true, scroll: 1400 },
  { name: 'protocol', path: '/dev/protocol?fixture=day10&as=owner' },
  { name: 'shell-studies', path: '/dev/shell?fixture=three&as=owner' },
  { name: 'shell-overview', path: '/dev/shell?fixture=three&as=owner&at=/studies/study-classroom' },
  { name: 'p-consent', path: '/dev/participant?screen=consent' },
  { name: 'p-conversation', path: '/dev/participant?screen=conversation' },
  { name: 'p-ended', path: '/dev/participant?screen=ended-complete' },
  { name: 'p-not-open', path: '/dev/participant?screen=not-open' },
  {
    name: 'someone-saved',
    path: '/dev/protocol?fixture=day10&as=owner&someone-first',
    async act(page) {
      await page.getByRole('button', { name: 'Change Interview guide' }).click();
      await page.getByRole('region', { name: '1. Interview guide', exact: true }).getByRole('button', { name: /How did you first come to use/ }).click();
      await page.getByRole('textbox', { name: 'What to ask' }).fill('When did an AI tool first come into one of your lessons?');
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Ben Okafor saved version 4 while you were editing/).waitFor();
    },
  },
  {
    name: 'settings-open',
    path: '/dev/protocol?fixture=day10&as=editor',
    async act(page) {
      await page.getByRole('button', { name: 'Change Live AI interviewer' }).click();
      await page.getByRole('button', { name: 'Change, interviewer model' }).click();
    },
  },
  {
    name: 'french-missing',
    path: '/dev/protocol?fixture=day10&as=owner',
    async act(page) {
      await page.getByRole('button', { name: 'Change Participant consent and ending' }).click();
      const consent = page.getByRole('region', { name: 'Consent page', exact: true });
      await consent.getByRole('radio', { name: 'French' }).check({ force: true });
      await consent.getByRole('button', { name: /Cette étude demande/ }).first().click();
      await consent.getByRole('textbox', { name: /^Block text/ }).fill('');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText(/Add French text for/).waitFor();
    },
  },
  {
    name: 'try-it',
    path: '/dev/protocol?fixture=day10&as=owner',
    async act(page) {
      await page.getByRole('button', { name: 'Try interview' }).first().click();
      await page.getByRole('button', { name: /I consent/ }).click();
      await page.getByRole('log').getByText(/./).first().waitFor();
      await page.getByRole('textbox').fill('I teach chemistry. A colleague showed me how she used it to write practice questions.');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByText('The interviewer is replying…').waitFor({ state: 'detached' });
    },
  },
  { name: 'reader', path: '/dev/protocol?fixture=day60&as=reader' },
  // The first screen as a person meets it, not the whole page.
  { name: 'overview-first-screen', path: '/dev/overview?fixture=day10&as=owner', viewport: true },
];

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
let failed = false;
try {
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: { width, height: width === 375 ? 812 : 900 },
        deviceScaleFactor: width === 375 ? 2 : 1,
        reducedMotion: 'reduce',
      });
      await context.addInitScript((value) => localStorage.setItem('oi-theme', value), theme);
      for (const shot of SHOTS) {
        if (only && !shot.name.startsWith(only)) continue;
        const page = await context.newPage();
        page.on('dialog', (dialog) => void dialog.accept());
        try {
          await page.goto(`${origin}${shot.path}`);
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
          await page.getByRole('heading', { level: 1 }).first().waitFor();
          await page.evaluate(() => document.fonts.ready);
          // The place attaches its handlers after the first paint.
          await page.waitForLoadState('networkidle');
          if (shot.act) await shot.act(page);
          await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          const file = path.join(out, `${shot.name}-${width}-${theme}.png`);
          if (shot.viewport) {
            if (shot.scroll) {
              await page.evaluate((y) => window.scrollTo(0, y), shot.scroll);
              await page.waitForTimeout(250);
            }
            await page.screenshot({ path: file });
          } else {
            await page.addStyleTag({ content: '.sticky { position: static !important; }' });
            if (shot.section) await page.locator(shot.section).screenshot({ path: file });
            else await page.screenshot({ path: file, fullPage: true });
          }
          console.log(file);
        } catch (error) {
          failed = true;
          console.error(`${shot.name} ${width} ${theme}:`, error.message);
        } finally {
          await page.close();
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
