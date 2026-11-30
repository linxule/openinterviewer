import { defineConfig, globalIgnores } from 'eslint/config';
import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';

// The mechanical laws of docs/design/SYSTEM.md. Each regex is matched against
// plain string literals and template-literal chunks in every file under src/.
// A law with `only` may be used in exactly those files: the parts that own it.
const UI = 'src/components/ui/';
const laws = [
  {
    name: 'palette',
    regex: 'stone-',
    message: 'stone-* is not in the palette. Use paper-* and ink-* (docs/design/SYSTEM.md, Colour).',
  },
  {
    name: 'palette',
    regex: '(amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|teal|violet|yellow|zinc)-(50|[1-9]00|950)',
    message: 'Tailwind’s default palette is not in the system. Use paper, ink, action or error (docs/design/SYSTEM.md, Colour).',
  },
  {
    name: 'palette',
    regex: '(text|bg|border|fill|stroke|placeholder|divide|ring|from|via|to)-(white|black)',
    message: 'White and black are not in the palette. Use paper-* and ink-* (docs/design/SYSTEM.md, Colour).',
  },
  {
    name: 'serif',
    // The lookbehind lets the `--font-serif` custom property through.
    regex: '(?<!-)font-serif|input-verbatim',
    only: ['Verbatim.tsx', 'Turn.tsx', 'Memo.tsx', 'Citation.tsx', 'Field.tsx'],
    message:
      'Serif is people writing for people, and it comes only through the voice parts: Verbatim, Turn, Memo, Citation, or Field voice="words" (docs/design/SYSTEM.md, Voices).',
  },
  {
    name: 'evidence',
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke|from|via|to|shadow)-evidence|var\\(--evidence|trace-ring|trace-draw',
    only: ['Citation.tsx', 'Mark.tsx', 'Turn.tsx'],
    message:
      'Wine means words located in a transcript. Use Mark, MarkNote, Citation or Turn traced (docs/design/SYSTEM.md, Colour).',
  },
  {
    name: 'disclosure',
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke)-disclosure|var\\(--disclosure',
    only: ['Disclosure.tsx'],
    message: 'Ochre means “what a participant is told”. Use Disclosure (docs/design/SYSTEM.md, Colour).',
  },
  {
    name: 'success',
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke)-success|var\\(--success',
    message: 'Success has no colour: say what happened in words (docs/design/SYSTEM.md, Kill list).',
  },
];

const DIALOG_MESSAGE =
  'Browser dialogs are banned. Ask in place with ConfirmInPlace; say a failure in a Notice (docs/design/SYSTEM.md, Laws).';
const dialogRules = {
  'no-restricted-globals': ['error', ...['alert', 'confirm', 'prompt'].map((name) => ({ name, message: DIALOG_MESSAGE }))],
  'no-restricted-properties': [
    'error',
    ...['window', 'globalThis', 'self'].flatMap((object) =>
      ['alert', 'confirm', 'prompt'].map((property) => ({ object, property, message: DIALOG_MESSAGE }))
    ),
  ],
};

// Screens written before these laws, listed rather than fixed: each entry is a
// file and the laws it still breaks. Removing an entry is the fix; adding one
// needs an argument in review.
const listedBreaks = {
  'src/components/StudyDetail.tsx': ['dialogs', 'success'],
  'src/components/StudySetup.tsx': ['dialogs', 'success'],
  'src/components/StudyList.tsx': ['dialogs'],
  'src/components/Export.tsx': ['success'],
  'src/components/DemoSimulation.tsx': ['evidence'],
  'src/components/InterviewDetail.tsx': ['evidence'],
  'src/components/InterviewChat.tsx': ['serif'],
  'src/components/ui/Notice.tsx': ['success'],
};
function syntaxRule(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const breaks = listedBreaks[file] ?? [];
  const applicable = laws.filter(
    (law) => !(law.only && file.startsWith(UI) && law.only.includes(name)) && !breaks.includes(law.name)
  );
  return [
    'error',
    ...applicable.flatMap(({ regex, message }) => [
      { selector: `Literal[value=/${regex}/]`, message },
      { selector: `TemplateElement[value.raw=/${regex}/]`, message },
    ]),
  ];
}

const ownerFiles = [...new Set(laws.flatMap((law) => (law.only ?? []).map((name) => `${UI}${name}`)))];
const exceptionFiles = [...new Set([...ownerFiles, ...Object.keys(listedBreaks)])];

export default defineConfig([
  ...nextCoreWebVitals,
  {
    // Preserve the former Core Web Vitals lint scope. React Compiler adoption
    // and its stricter refactors should be a separate, deliberate change.
    rules: {
      'prefer-const': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/static-components': 'off',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': syntaxRule('src/'),
      ...dialogRules,
      'no-restricted-imports': ['error', {
        paths: [{
          name: 'framer-motion',
          message: 'Motion is two named gestures in CSS, settle and the trace (docs/design/SYSTEM.md, Motion).',
        }],
      }],
    },
  },
  ...exceptionFiles.map((file) => ({
    files: [file],
    rules: {
      'no-restricted-syntax': syntaxRule(file),
      ...((listedBreaks[file] ?? []).includes('dialogs')
        ? { 'no-restricted-globals': 'off', 'no-restricted-properties': 'off' }
        : {}),
    },
  })),
  globalIgnores([
    '.next/**',
    'dist/**',
    'next-env.d.ts',
    'playwright-report*/**',
    'test-results/**',
    '**/.open-next/**',
    '**/.wrangler/**',
    'cloudflare/worker-configuration.d.ts',
  ]),
]);
