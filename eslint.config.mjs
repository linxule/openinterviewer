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
    // The marking ink is a person's, put on the sheet only by the reading parts.
    // `mark-choosing` is free: words being chosen take the marker wherever a place picks them.
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke|from|via|to|shadow)-evidence(-ink)?|var\\(--evidence|mark-(made|open|name)|trace-ring|trace-draw',
    only: ['Mark.tsx', 'Turn.tsx'],
    message:
      'The marker is put on the sheet by a person reading, and it has one look. Use Mark, MarkNote, MarkedName, or Turn traced (docs/design/DIRECTION.md, Marks).',
  },
  {
    name: 'disclosure',
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke)-disclosure|var\\(--disclosure',
    only: ['Disclosure.tsx'],
    message: 'The dashed outline round what a participant is told (a preview, a practice, synthetic) has one look. Use Disclosure (docs/design/DIRECTION.md).',
  },
  {
    name: 'ground',
    // The classes that paint a study's colour, and the colour's own values.
    regex: '(bg|text|border|decoration|outline|ring|fill|stroke)-(study|on-study|study-name)(?![\\w-])|bleed-study|(?<![\\w-])swatch(?![\\w-])|var\\(--(mark|field|on-field|study)(?![\\w-])',
    only: ['StudyFrame.tsx', 'Lines.tsx', 'Ground.tsx', 'GroundChoice.tsx', 'Theme.tsx', 'Choice.tsx'],
    message:
      'A study’s colour comes through the frame parts: StudyFrame, PaperFrame, ParticipantPage, Ground, StudyRow, GroundChoice or ActionBar (docs/design/DIRECTION.md).',
  },
  {
    name: 'focus',
    // Tailwind 4's outline-none sets the outline style to none, and a later
    // focus-visible:outline-[3px] only sets the width: nothing draws.
    regex: 'outline-(none|hidden|0)(?![\\w-])',
    message: 'Nothing turns the focus outline off: the global :focus-visible rule draws it for every part and place (docs/design/SYSTEM.md, Laws).',
  },
  {
    name: 'success',
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke)-success|var\\(--success',
    message: 'Success has no colour: say what happened in words (docs/design/SYSTEM.md, Kill list).',
  },
];

// A study's colour and the surfaces drawn on it are set by the frame parts
// (StudyFrame, PaperFrame, ParticipantPage, Ground, StudyRow, ActionBar,
// Notice, Disclosure), never by a place: a place passes a `ground`, it does
// not paint one. Matched against JSX attributes, outside src/components/ui.
const GROUND_LAW = {
  name: 'ground',
  selector: 'JSXAttribute[name.name=/^data-(ground|ground-host|study|surface)$/]',
  message:
    'A study’s colour comes through the frame parts: StudyFrame, PaperFrame, ParticipantPage, Ground or StudyRow (docs/design/DIRECTION.md).',
};

// A study is one colour everywhere because one function decides it. Calling
// the id's colour directly skips the study's own choice.
const STUDY_GROUND = 'src/lib/protocol/ground.ts';
const STUDY_GROUND_LAW = {
  selector: "CallExpression[callee.name='groundOf']",
  message: 'A study’s colour is studyGround(studyId, protocol.ground), never groundOf alone, so it is the same in every place (docs/design/DIRECTION.md).',
};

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
  'src/components/DemoSimulation.tsx': ['evidence', 'focus'],
  'src/components/InterviewDetail.tsx': ['evidence', 'focus'],
  'src/components/InterviewChat.tsx': ['serif'],
  // The specimen stands several pages in one, so it marks where each would begin.
  'src/app/dev/system/Specimen.tsx': ['ground'],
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
    ...(file.startsWith(UI) || breaks.includes(GROUND_LAW.name) ? [] : [{ selector: GROUND_LAW.selector, message: GROUND_LAW.message }]),
    ...(file === STUDY_GROUND ? [] : [STUDY_GROUND_LAW]),
  ];
}

const ownerFiles = [...new Set(laws.flatMap((law) => (law.only ?? []).map((name) => `${UI}${name}`)))];
const exceptionFiles = [...new Set([...ownerFiles, ...Object.keys(listedBreaks), STUDY_GROUND])];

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
  {
    // The parts themselves set a study's colour and its surfaces.
    files: [`${UI}**/*.{ts,tsx}`],
    rules: { 'no-restricted-syntax': syntaxRule(UI) },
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
