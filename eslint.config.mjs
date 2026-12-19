import { defineConfig, globalIgnores } from 'eslint/config';
import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';

// The mechanical laws of docs/design/SYSTEM.md. Each regex is matched against
// plain string literals and template-literal chunks in every file under src/.
// A law with `only` may be used in exactly those files: the parts that own it; one with `ui`, in any part.
const UI = 'src/components/ui/';
const laws = [
  {
    regex: 'stone-',
    message: 'stone-* is not in the palette. Use paper-* and ink-* (docs/design/SYSTEM.md, Colour).',
  },
  {
    regex: '(amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|teal|violet|yellow|zinc)-(50|[1-9]00|950)',
    message: 'Tailwind’s default palette is not in the system. Use paper, ink, action or error (docs/design/SYSTEM.md, Colour).',
  },
  {
    regex: '(text|bg|border|fill|stroke|placeholder|divide|ring|from|via|to)-(white|black)',
    message: 'White and black are not in the palette. Use paper-* and ink-* (docs/design/SYSTEM.md, Colour).',
  },
  {
    // The lookbehind lets the `--font-serif` custom property through.
    regex: '(?<!-)font-serif',
    only: ['Verbatim.tsx', 'Turn.tsx', 'Memo.tsx', 'Citation.tsx', 'Field.tsx'],
    message:
      'Serif is people writing for people, and it comes only through the voice parts: Verbatim, Turn, Memo, Citation, or Field voice="words" (docs/design/SYSTEM.md, Voices).',
  },
  {
    // The marking ink is a person's, put on the sheet only by the reading parts.
    // `mark-choosing` is free: words being chosen take the marker wherever a place picks them.
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke|from|via|to|shadow)-evidence(-ink)?|var\\(--evidence|mark-(made|open|name)|trace-draw',
    only: ['Mark.tsx', 'Turn.tsx'],
    message:
      'The marker is put on the sheet by a person reading, and it has one look. Use Mark, MarkNote, MarkedName, or Turn traced (docs/design/DIRECTION.md, Marks).',
  },
  {
    regex: '(text|bg|border|decoration|outline|ring|fill|stroke)-disclosure|var\\(--disclosure',
    only: ['Disclosure.tsx'],
    message: 'The dashed outline round what a participant is told (a preview, a practice, synthetic) has one look. Use Disclosure (docs/design/DIRECTION.md).',
  },
  {
    // The classes that paint a study's colour, and the values of its family of tones.
    regex: '(bg|text|border|decoration|outline|ring|fill|stroke)-(study|study-name)(?![\\w-])|(?<![\\w-])swatch(?![\\w-])|var\\(--(mark|field|on-field|study|wash|deep|night-field|quote|quote-on-field|evidence-wash)(?![\\w-])',
    only: ['StudyFrame.tsx', 'Lines.tsx', 'Ground.tsx', 'GroundChoice.tsx', 'Theme.tsx', 'Choice.tsx', 'Quote.tsx'],
    message:
      'A study’s colour comes through the frame parts: StudyFrame, PaperFrame, ParticipantPage, Ground, StudyRow, GroundChoice or ActionBar (docs/design/DIRECTION.md).',
  },
  {
    // The study's quote hung before a participant's words found in the record.
    regex: '(?<![\\w-])quote-hang(?![\\w-])',
    only: ['Turn.tsx', 'Verbatim.tsx'],
    message:
      'A participant’s located words hang the study’s quote through Turn, Verbatim hang or Citation; words the model claims but the record lacks are UnlocatedQuote (docs/design/DIRECTION.md).',
  },
  {
    // How a control looks (an underlined action, the primary slab, a segment) is drawn by the
    // parts, so every link and button of a kind looks and behaves the same.
    regex: '(?<![\\w-])(text-action|bg-action|border-action|segment)(?![\\w-])|(?<![\\w])underline(?!\\w)|(?<![\\w-])decoration-',
    ui: true,
    message:
      'A link or a button takes its look from a part: TextLink, InlineLink, Button, RegisterRow, Choice, or QUIET_LINK and PRIMARY_LINK for a Link (docs/design/SYSTEM.md, Laws).',
  },
  {
    // Tailwind 4's outline-none sets the outline style to none, and a later
    // focus-visible:outline-[3px] only sets the width: nothing draws.
    regex: 'outline-(none|hidden|0)(?![\\w-])',
    message:
      'Nothing turns the focus outline off: globals.css draws focus for every part and place, either as the global :focus-visible ring or the editorial baseline on CONTROL fields (docs/design/SYSTEM.md, Laws).',
  },
];

// A study's colour and the surfaces drawn on it are set by the frame parts
// (StudyFrame, PaperFrame, ParticipantPage, Ground, StudyRow, ActionBar,
// Notice, Disclosure), never by a place: a place passes a `ground`, it does
// not paint one. Matched against JSX attributes, outside src/components/ui.
const GROUND_LAW = {
  selector: 'JSXAttribute[name.name=/^data-(ground|ground-host|study|surface)$/]',
  message:
    'A study’s colour comes through the frame parts: StudyFrame, PaperFrame, ParticipantPage, Ground or StudyRow (docs/design/DIRECTION.md).',
};

// A link outside the parts takes a part's look: an `<a>` or a `<Link>` in a
// screen carries TEXT_LINK, QUIET_LINK or PRIMARY_LINK, or is a part (TextLink,
// InlineLink, WordmarkLink, RegisterRow...). Without it a bare link would pass
// the look law above while looking like nothing.
const LINK_LAW = {
  selector:
    "JSXOpeningElement[name.name=/^(a|Link)$/]:not(:has(JSXAttribute[name.name='className'] Identifier[name=/^(TEXT_LINK|QUIET_LINK|PRIMARY_LINK)$/]))",
  message:
    'A link takes its look from a part: TextLink, InlineLink, WordmarkLink, RegisterRow, or TEXT_LINK, QUIET_LINK or PRIMARY_LINK on an <a> or Link (docs/design/SYSTEM.md, Laws).',
};

// The link law reads the name `Link`, so next/link is always imported by it.
const LINK_NAME_LAW = {
  selector:
    "ImportDeclaration[source.value='next/link'] > :matches(ImportDefaultSpecifier, ImportNamespaceSpecifier, ImportSpecifier[imported.name='default'])[local.name!='Link']",
  message: 'Import next/link as Link, so the link law reads it (docs/design/SYSTEM.md, Laws).',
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

function syntaxRule(file) {
  const name = file.slice(file.lastIndexOf('/') + 1);
  const applicable = laws.filter(
    (law) => !(file.startsWith(UI) && (law.ui || law.only?.includes(name)))
  );
  return [
    'error',
    ...applicable.flatMap(({ regex, message }) => [
      { selector: `Literal[value=/${regex}/]`, message },
      { selector: `TemplateElement[value.raw=/${regex}/]`, message },
    ]),
    ...(file.startsWith(UI) ? [] : [GROUND_LAW, LINK_LAW, LINK_NAME_LAW]),
    ...(file === STUDY_GROUND ? [] : [STUDY_GROUND_LAW]),
  ];
}

const ownerFiles = new Set([STUDY_GROUND, ...laws.flatMap((law) => (law.only ?? []).map((name) => `${UI}${name}`))]);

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
  ...Array.from(ownerFiles, (file) => ({
    files: [file],
    rules: {
      'no-restricted-syntax': syntaxRule(file),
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
