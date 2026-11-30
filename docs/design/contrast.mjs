#!/usr/bin/env node
// WCAG 2.2 contrast of every text and control pairing the system uses, in
// Paper and Night, read from the tokens in src/app/globals.css. Prints the
// Markdown table that docs/design/SYSTEM.md carries; exits 1 if any pairing
// falls below its AA threshold.
//
//   node docs/design/contrast.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), 'utf8');

function tokens(selector) {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)].map(([, name, r, g, b]) => [name, [r, g, b].map(Number)])
  );
}

const themes = { Paper: tokens("[data-theme='paper'] {"), Night: tokens("[data-theme='night'] {") };

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const GROUNDS = ['paper-0', 'paper-1', 'paper-2'];
// [foreground, grounds, threshold, what it is]
const PAIRS = [
  ['ink-900', GROUNDS, 4.5, 'Headings, a participant’s words'],
  ['ink-700', GROUNDS, 4.5, 'Body'],
  ['ink-500', GROUNDS, 4.5, 'Facts, the interviewer’s voice, placeholders'],
  ['action', GROUNDS, 4.5, 'Links and text buttons'],
  ['error', GROUNDS, 4.5, 'What failed'],
  ['evidence', ['paper-0', 'paper-1'], 4.5, 'Citation numeral'],
  ['paper-1', ['action'], 4.5, 'Primary button text'],
  ['paper-1', ['error'], 4.5, 'Destructive button text'],
  ['disclosure-ink', ['disclosure'], 4.5, 'Disclosure band text'],
  ['ink-400', GROUNDS, 3, 'Control edges: fields, quiet buttons, choices'],
  ['action', ['paper-0', 'paper-1', 'paper-2'], 3, 'Focus ring, current place'],
  ['evidence', ['paper-0', 'paper-1'], 3, 'Mark underline, note rule'],
  ['ink-900', ['paper-2'], 3, 'Selected choice edge, notice rule'],
];

let failed = false;
const rows = ['| Pairing | Use | AA | Paper | Night |', '|---|---|---|---|---|'];
for (const [fg, grounds, threshold, use] of PAIRS) {
  for (const bg of grounds) {
    const cells = Object.values(themes).map((t) => {
      const value = ratio(t[fg], t[bg]);
      if (value < threshold) failed = true;
      return `${value.toFixed(2)}${value < threshold ? ' FAIL' : ''}`;
    });
    rows.push(`| \`${fg}\` on \`${bg}\` | ${use} | ${threshold}:1 | ${cells.join(' | ')} |`);
  }
}
console.log(rows.join('\n'));
process.exit(failed ? 1 : 0);
