#!/usr/bin/env node
// Screenshots of the development-only shell page (src/app/dev/shell): the top
// bar, the Studies list and a study's places on a synthetic installation, at
// 1280 and 375 pixels wide, in Paper and Night, with the Playwright the
// repository already installs. It starts `next dev` on its own port and stops
// it when done, unless given the origin of a server that is already running.
// Night is set the way a person sets it: the remembered choice in this
// browser's storage, applied by the page before its first paint.
//
//   node scripts/dev/shell-screenshots.mjs <output directory> [port | origin]

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [outArg, where] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node scripts/dev/shell-screenshots.mjs <output directory> [port | origin]');
  process.exit(2);
}
const out = path.resolve(outArg);
const running = where?.startsWith('http') ? where.replace(/\/$/, '') : null;
const port = Number(running ? new URL(running).port : where ?? 3292);
const origin = running ?? `http://localhost:${port}`;
const WIDTHS = [1280, 375];
const THEMES = ['paper', 'night'];

const shown = (fixture, at, as = 'owner') => `/dev/shell?fixture=${fixture}&as=${as}&at=${encodeURIComponent(at)}`;
const STUDY = '/studies/study-classroom';

/** Each shot: a page, the heading it waits for, the region or words that show it has loaded, and what a person does on it before the picture is taken. */
const SHOTS = [
  { name: 'studies-no-project', path: shown('none', '/studies'), heading: 'Studies' },
  {
    name: 'studies-project-created',
    path: shown('none', '/studies'),
    heading: 'Studies',
    async act(page) {
      await page.getByRole('textbox', { name: 'Project name' }).fill('Teachers and AI');
      await page.getByRole('button', { name: 'Create project' }).click();
      await page.getByRole('link', { name: 'New study in Teachers and AI' }).waitFor();
    },
  },
  ...['owner', 'editor', 'reader'].flatMap((as) => [
    { name: `studies-one-${as}`, path: shown('one', '/studies', as), heading: 'Studies' },
    { name: `studies-no-study-${as}`, path: shown('empty', '/studies', as), heading: 'Studies' },
  ]),
  { name: 'studies-three-projects', path: shown('three', '/studies'), heading: 'Studies' },
  { name: 'studies-no-membership', path: shown('stranger', '/studies'), heading: 'Studies' },
  { name: 'studies-signed-out', path: shown('signed-out', '/studies'), heading: 'Studies' },
  { name: 'overview-owner', path: shown('one', STUDY), heading: 'Overview', settled: 'Participant links' },
  { name: 'overview-reader', path: shown('one', STUDY, 'reader'), heading: 'Overview', settled: 'Participant links' },
  { name: 'protocol-version-3', path: `${shown('one', `${STUDY}/interview-protocol`)}&version=3`, heading: 'Interview protocol, version 3' },
  { name: 'protocol-owner', path: shown('one', `${STUDY}/interview-protocol`), heading: 'Interview protocol', settled: '1. Interview guide' },
  { name: 'protocol-editor', path: shown('one', `${STUDY}/interview-protocol`, 'editor'), heading: 'Interview protocol', settled: '1. Interview guide' },
  { name: 'protocol-reader', path: shown('three', '/studies/ward-handover/interview-protocol'), heading: 'Interview protocol', settled: '1. Interview guide' },
  { name: 'interviews-owner', path: shown('one', `${STUDY}/interviews`), heading: 'Interviews', text: 'Interview 12' },
  { name: 'interview-12-editor', path: shown('one', `${STUDY}/interviews/12`, 'editor'), heading: 'Interview 12', text: 'I teach English at a secondary school' },
  { name: 'interview-12-reader', path: shown('one', `${STUDY}/interviews/12`, 'reader'), heading: 'Interview 12', text: 'I teach English at a secondary school' },
  { name: 'files-reader', path: shown('three', '/studies/ward-handover/files'), heading: 'Files' },
  { name: 'study-not-open', path: shown('three', '/studies/someone-elses/interviews'), heading: 'Interviews' },
  { name: 'new-study', path: `${shown('empty', '/studies/new', 'editor')}&project=teachers-and-ai`, heading: 'New study' },
];

async function waitForServer(server) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`next dev exited with ${server.exitCode}`);
    try {
      const response = await fetch(`${origin}/dev/shell`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('next dev did not serve /dev/shell in time');
}

await mkdir(out, { recursive: true });
const server = running
  ? null
  : spawn(path.resolve('node_modules/.bin/next'), ['dev', '--port', String(port)], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
const stop = () => {
  try {
    if (server) process.kill(-server.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
};
process.on('exit', stop);

let failed = false;
try {
  if (server) await waitForServer(server);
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
        for (const shot of SHOTS) {
          const page = await context.newPage();
          await page.goto(`${origin}${shot.path}`);
          // Next's development overlay is not part of the page; a sticky bar would freeze over the words in a full-page picture.
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; } [data-save-bar], .sticky { position: static !important; }' });
          await page.getByRole('heading', { name: shot.heading, level: 1 }).first().waitFor();
          if (shot.settled) await page.getByRole('region', { name: shot.settled }).waitFor();
          if (shot.text) await page.getByText(shot.text).first().waitFor();
          if (shot.act) await shot.act(page);
          await page.evaluate(() => document.fonts.ready);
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
