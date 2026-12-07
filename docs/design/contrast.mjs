#!/usr/bin/env node
// WCAG 2.2 contrast of every text and control pairing the system uses, in
// Paper and Night and on every study colour, read from the tokens in
// src/app/globals.css. It also checks that each study colour in the CSS is the
// one src/lib/protocol/ground.ts hands out, in its order, with the value,
// the type, the marking ink and the family of tones (wash, deep, the quote on
// the field) src/components/ui/grounds.ts derives, so the CSS cannot drift from the rule
// a researcher's own colour goes through. Prints the Markdown tables that
// docs/design/DIRECTION.md carries; exits 1 on any failure.
//
//   node docs/design/contrast.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GROUNDS } from '../../src/lib/protocol/ground.ts';
import { DEEP_LUMINANCE, GROUND_COLOURS, MARK_LUMINANCE, NIGHT_FIELD_LUMINANCE, WASH_LUMINANCE, deepOf, markOf, nightFieldOf, parseHex, quoteOn, typeOn, washOf } from '../../src/components/ui/grounds.ts';

const css = readFileSync(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), 'utf8');

function block(selector) {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`no ${selector} in globals.css`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}
const triples = (body) =>
  Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)].map(([, name, r, g, b]) => [name, [r, g, b].map(Number)]));

const both = triples(block(":root {\n    --no-study-mark"));
const themes = Object.fromEntries(
  [['Paper', "[data-theme='paper'] {"], ['Night', "[data-theme='night'] {"]].map(([name, selector]) => [name, { ...both, ...triples(block(selector)) }])
);

// The study colours: `[data-ground='name'],` then the field, the type on it and its marking ink.
const grounds = Object.fromEntries(
  [...css.matchAll(/\[data-ground='(\w+)'\],\n[^{]+\{([^}]+)\}/g)].map(([, name, body]) => [name, triples(body)])
);
if (Object.keys(grounds).length === 0) throw new Error('no study colours in globals.css');

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);

let failed = false;
const problems = [];
const cell = (value, threshold) => {
  if (value < threshold) failed = true;
  return `${value.toFixed(2)}${value < threshold ? ' FAIL' : ''}`;
};

// The sheet and the tool's own surfaces, in each theme. [pairing, use, threshold, (theme) => ratio]
const SHEET = [
  ['`ink-900` on the sheet', 'Headings, a participant’s words, links, buttons', 4.5, (t) => ratio(t['sheet-ink-900'], t.sheet)],
  ['`ink-700` on the sheet', 'Body', 4.5, (t) => ratio(t['sheet-ink-700'], t.sheet)],
  ['`ink-500` on the sheet', 'Facts, the interviewer’s voice, placeholders', 4.5, (t) => ratio(t['sheet-ink-500'], t.sheet)],
  ['`ink-400` on the sheet', 'The edge of a control that is “not now”; a removed suggestion’s rule', 3, (t) => ratio(t['sheet-ink-400'], t.sheet)],
  ['`ink-900` on the grey field', 'What a person types; a row under the pointer', 4.5, (t) => ratio(t['sheet-ink-900'], t['sheet-grey'])],
  ['`ink-500` on the grey field', 'A placeholder', 4.5, (t) => ratio(t['sheet-ink-500'], t['sheet-grey'])],
  ['`ink-400` on the grey field', 'The rule under a control, so it reads as a field (1.4.11)', 3, (t) => ratio(t['sheet-ink-400'], t['sheet-grey'])],
  ['the sheet on `ink-900`', 'The primary button, the chosen segment, the notice (Paper)', 4.5, (t) => ratio(t.sheet, t['sheet-ink-900'])],
  ['the sheet on `ink-700`', 'A button under the pointer inside the notice', 4.5, (t) => ratio(t.sheet, t['sheet-ink-700'])],
  ['`ink-900` on `notice-bg`', 'Notice body text (inverted in Paper, elevated obsidian in Night)', 4.5, (t) => ratio(t['notice-ink'], t['notice-bg'])],
  ['`error` on the sheet', 'What failed, in words; the button that deletes', 4.5, (t) => ratio(t['sheet-error'], t.sheet)],
  ['`error` on the grey field', 'A field’s bar when what was typed cannot be kept', 3, (t) => ratio(t['sheet-error'], t['sheet-grey'])],
  ['the sheet on `error`', 'The button that deletes, under the pointer', 4.5, (t) => ratio(t.sheet, t['sheet-error'])],
  ['`error` on the notice', 'The bar of a notice that says what failed', 3, (t) => ratio(t['inverse-error'], t['notice-bg'])],
  ['the marker with no study, on the sheet', 'A mark on a screen outside a study (seen without colour)', 3, (t) => ratio(t['no-study-mark'], t.sheet)],
  ['words on the marker with no study', 'Marked words outside a study', 4.5, (t) => ratio(t['mark-ink'], t['no-study-mark'])],
];

const sheetRows = ['| Pairing | Use | AA | Paper | Night |', '|---|---|---|---|---|'];
for (const [pairing, use, threshold, measure] of SHEET) {
  sheetRows.push(`| ${pairing} | ${use} | ${threshold}:1 | ${Object.values(themes).map((t) => cell(measure(t), threshold)).join(' | ')} |`);
}

// Every study colour: its type on its field; its marking ink as a band on each
// sheet and under words; and in Night, the ink as the study's name and the
// place you are in.
const { Paper, Night } = themes;
const studyRows = [
  '| Study | Field | Type on it (4.5) | Marking ink | Night cloth | Mark on Night cloth (4.5) | Ink on Night cloth (4.5) | Band on white (3) | Words on the band (4.5) | Band on Night (3) |',
  '|---|---|---|---|---|---|---|---|---|---|',
];
const familyRows = [
  '| Study | Wash | Deep | Quote on the field (4.5) | Ink on the wash (4.5) | Deep on the wash (4.5) |',
  '|---|---|---|---|---|---|',
];
const order = [...GROUNDS];
if (order.join() !== Object.keys(GROUND_COLOURS).join()) problems.push(`ui/grounds.ts lists ${Object.keys(GROUND_COLOURS).join(', ')}; lib/protocol/ground.ts hands out ${order.join(', ')}`);
if (order.join() !== Object.keys(grounds).join()) problems.push(`globals.css lists ${Object.keys(grounds).join(', ')}; lib/protocol/ground.ts hands out ${order.join(', ')}`);
for (const [name, g] of Object.entries(grounds)) {
  const source = GROUND_COLOURS[name];
  if (!source) {
    problems.push(`${name} is in globals.css and not in grounds.ts`);
    continue;
  }
  if (hex(g.field) !== source) problems.push(`${name}: globals.css has ${hex(g.field)}, grounds.ts ${source}`);
  const type = typeOn(source) === 'ink' ? Paper['sheet-ink-900'] : Paper.sheet;
  if (!near(g['on-field'], type)) problems.push(`${name}: the type on it should be ${hex(type)}, globals.css has ${hex(g['on-field'])}`);
  const rule = parseHex(markOf(source));
  if (!near(g.mark, rule)) problems.push(`${name}: its marking ink by the rule is ${hex(rule)}, globals.css has ${hex(g.mark)}`);
  const nightRule = parseHex(nightFieldOf(source));
  if (!g['night-field'] || !near(g['night-field'], nightRule)) problems.push(`${name}: its nocturnal cloth by the rule is ${hex(nightRule)}, globals.css has ${g['night-field'] ? hex(g['night-field']) : 'none'}`);
  for (const [token, derived] of [['wash', washOf(source)], ['deep', deepOf(source)], ['quote-on-field', quoteOn(source)]]) {
    if (!g[token] || !near(g[token], parseHex(derived))) problems.push(`${name}: its ${token} by the rule is ${derived}, globals.css has ${g[token] ? hex(g[token]) : 'none'}`);
  }
  if (g.wash && g.deep && g['quote-on-field']) {
    familyRows.push(
      `| \`${name}\` | \`${hex(g.wash)}\` | \`${hex(g.deep)}\` | ${cell(ratio(g['quote-on-field'], g.field), 4.5)} | ${cell(ratio(Paper['sheet-ink-900'], g.wash), 4.5)} | ${cell(ratio(g.deep, g.wash), 4.5)} |`
    );
  }
  studyRows.push(
    `| \`${name}\` | \`${hex(g.field)}\` | ${cell(ratio(g['on-field'], g.field), 4.5)} | \`${hex(g.mark)}\` | \`${hex(g['night-field'])}\` | ${cell(ratio(g.mark, g['night-field']), 4.5)} | ${cell(ratio(Night['sheet-ink-900'], g['night-field']), 4.5)} | ${cell(ratio(g.mark, Paper.sheet), 3)} | ${cell(ratio(g.mark, Paper['mark-ink']), 4.5)} | ${cell(ratio(g.mark, Night.sheet), 3)} |`
  );
}

console.log(`${sheetRows.join('\n')}\n\n${studyRows.join('\n')}\n\n${familyRows.join('\n')}\n\nEvery marking ink is its study's hue at luminance ${MARK_LUMINANCE}; every nocturnal cloth is at luminance ${NIGHT_FIELD_LUMINANCE}; every wash at ${WASH_LUMINANCE}; every deep tone at ${DEEP_LUMINANCE} or darker, as far as its quote on a light field needs.`);
for (const problem of problems) console.error(`DRIFT ${problem}`);
process.exit(failed || problems.length ? 1 : 0);
