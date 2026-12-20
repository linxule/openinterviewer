// The education-research study: how secondary-school teachers started using
// generative AI in their lessons. Noor and every record here are fictional; no
// model wrote any of it.

import { seededInterview, type DemoContrastingReading, type DemoInterview } from '../records';
import type {
  DemoBranch,
  DemoChoice,
  DemoFinding,
  DemoSampleImport,
  DemoScript,
  DemoTranscriptQuestion,
} from '../script';
import { DEMO_MODELS, LANGUAGES, type DemoProtocol } from '../study';

const CONTRASTING_MODEL = {
  provider: 'claude',
  model: 'claude-sonnet-5-5',
  effort: 'high',
} as const;

const GUIDE = [
  'Think of the first time you used a generative AI tool for a lesson. What were you trying to do?',
  'What happened when it met your students?',
  'Where do you now draw the line on using it in your teaching?',
] as const;

const PROTOCOL: DemoProtocol = {
  name: 'Teachers bringing generative AI into their lessons',
  ground: 'marigold',
  researchQuestion:
    'How do secondary-school teachers come to use generative AI in their lessons, and how do they decide where it belongs in their teaching?',
  languages: LANGUAGES,
  consent: {
    en: {
      clauses: [
        'This study asks how secondary-school teachers started using generative AI in their lessons, and what they weigh when they decide where it belongs.',
        'Taking part is your choice. You can finish at any time or leave and delete your answers.',
        'In this demo, your choices stay in this tab. The demo sends nothing and clears when you refresh.',
      ],
      acceptLabel: 'I agree — start interview',
    },
    es: {
      clauses: [
        'Este estudio analiza cómo empezaron los docentes de secundaria a usar la inteligencia artificial generativa en sus clases y qué aspectos tienen en cuenta al decidir dónde encaja.',
        'Participar es tu decisión. Puedes terminar en cualquier momento o salir y borrar tus respuestas.',
        'En esta demostración, tus elecciones se quedan en esta pestaña. No se envían y se borran al recargar la página.',
      ],
      acceptLabel: 'Acepto — iniciar la entrevista',
    },
    zh: {
      clauses: [
        '本研究想了解中学教师如何开始在课堂上使用生成式人工智能，以及他们在决定它适合用在哪里时会考虑什么。',
        '是否参加由你决定。你可以随时结束访谈，也可以退出并删除回答。',
        '在此演示中，你的选择只保留在当前标签页，不会发送给任何人。刷新页面后，选择将被清除。',
      ],
      acceptLabel: '我同意，开始访谈',
    },
  },
  topicGuide: GUIDE,
  instructions:
    'Ask about one lesson the teacher remembers. Follow what they say about their students before moving on. Ask one question at a time.',
  thankYou: {
    en: 'Thank you for sharing how generative AI came into your teaching and where you draw the line.',
    es: 'Gracias por contarnos cómo llegó la IA generativa a tus clases y dónde pones el límite.',
    zh: '感谢你分享生成式人工智能如何走进你的教学，以及你如何划定它的使用界限。',
  },
  readingFocus:
    'Mark passages where teachers describe checking AI output before class and deciding where AI belongs in teaching.',
  codebook: [
    'Verification labor',
    'Responding to suspected use',
    'Differentiation judgment',
    'Teacher as gatekeeper',
    'Making the process visible',
    'Professional discretion',
  ],
  models: DEMO_MODELS,
  voice: 'Off',
};

const FIRST_CHOICES: readonly DemoChoice[] = [
  {
    id: 'planning',
    path: 'planning',
    text: 'I was planning late for a class of 15-year-olds and asked it for three warm-up activities.',
  },
  {
    id: 'students',
    path: 'students',
    text: 'A student handed in an essay that read like it, so I tried it to see what they had seen.',
  },
  {
    id: 'department',
    path: 'department',
    text: 'Our department head shared a prompt for differentiated worksheets and asked us all to try it.',
  },
];

const CLOSING_MESSAGE =
  'Thank you. That is the end of my questions. Your account will sit alongside other teachers’ interviews in this study.';

// Every line a reading, memo or finding says about the visitor's interview holds
// for each answer the visitor could have picked at that point: the second
// answers of a branch share its claim about turn 4, the third answers its
// claim about turn 6. What a reading keeps when the last answer is not the
// script's (`theme`, `firstAnswersSummary`, `interpretation`) rests on turns 2 and 4.
const BRANCHES = {
  planning: {
    label: 'Planning time',
    followUp: 'You used it to save planning time. What did you change before the activities reached your class?',
    secondChoices: [
      { id: 'planning-checked', text: 'I checked every step. Two of the three warm-ups had the method slightly wrong, and fixing them took most of the time I had saved.' },
      { id: 'planning-facts', text: 'I checked them against the textbook. One used the wrong formula, and rewriting it took most of the time I had saved.' },
    ],
    deepProbe: 'You checked it before students saw it. Where do you now draw the line on using it in your teaching?',
    thirdChoices: [
      { id: 'planning-drafts', text: 'It can draft things I check first. It never talks to my students directly.' },
      { id: 'planning-grading', text: 'I use it to draft lessons I check, never to grade. Anything my students see or get back comes from me.' },
    ],
    humanCode: 'Verification labor',
    memo: 'Time saved at planning was partly spent again on checking. Compare with the math teacher in Interview 1.',
    proposedCode: 'Teacher as gatekeeper',
    modelReason: 'The answer keeps the teacher between the tool and the students.',
    theme: 'Checking costs part of the time saved',
    summary:
      'Noor turned to the tool to save planning time, checked what it produced before class, and keeps their own check between the tool and the students.',
    firstAnswersSummary: 'Noor turned to the tool to save planning time and checked what it produced before it reached the class.',
    interpretation:
      'The tool came in as a private planning aid, and the teacher’s checking is what made its output usable in class.',
    hypothesis: 'Do teachers who start with planning keep the tool on their own side of the desk?',
    nuance: 'The time saved came back as checking, yet the teacher still uses the tool.',
    contrastingReading: {
      ...CONTRASTING_MODEL,
      evidenceTurn: 6,
      theme: 'Drafting aid kept behind the teacher’s review',
      summary:
        'Noor keeps generative AI as a drafting aid and requires every output to pass through their own review before anything reaches students.',
      interpretation:
        'Rather than stopping use after finding errors, Noor defines a boundary around where generated drafts stop.',
      markedTurn: 4,
      markedCode: 'Verification labor',
      markedReason: 'Checking and fixing errors in the generated warm-ups took most of the planning time saved.',
    },
  },
  students: {
    label: 'Student use first',
    followUp: 'You met it through a student’s work. What did you do about that essay?',
    secondChoices: [
      { id: 'students-talk', text: 'I asked the student to talk me through the argument. They could not, so we started again together.' },
      { id: 'students-ask', text: 'I asked the student how they had written it. They showed me, and we talked about what they had handed over to the tool.' },
    ],
    deepProbe: 'Since then, where do you draw the line on using it in your teaching?',
    thirdChoices: [
      { id: 'students-process', text: 'I grade the drafts and a short conversation now, not only the final essay.' },
      { id: 'students-open', text: 'We use it together in class, and students show me each step they took with it.' },
    ],
    humanCode: 'Responding to suspected use',
    memo: 'The first response was a conversation, not a detector. Compare with the history teacher in Interview 2.',
    proposedCode: 'Making the process visible',
    modelReason: 'The answer moves attention from the finished work to how it was made.',
    theme: 'A suspected essay became a conversation',
    summary:
      'Noor first met the tool in a student’s essay, talked with the student about how it was written, and now looks at how work is made, not only at the finished piece.',
    firstAnswersSummary: 'Noor first met the tool in a student’s essay and responded by talking with the student about how it was written.',
    interpretation:
      'The response was teaching rather than punishment: the teacher made the student’s process something to talk about.',
    hypothesis: 'Does looking at how work is made change how students use the tool, or only whether they say so?',
    nuance: 'The teacher’s first move was to ask, not to accuse.',
    contrastingReading: {
      ...CONTRASTING_MODEL,
      evidenceTurn: 2,
      theme: 'Testing the tool from a student’s perspective',
      summary:
        'Noor first tried generative AI to see what a student had encountered, then shifted class work so the steps behind an assignment stay visible.',
      interpretation:
        'Trying the tool directly shaped how Noor redesigned classroom work rather than treating the essay only as a rule violation.',
      markedTurn: 6,
      markedCode: 'Making the process visible',
      markedReason: 'The teacher reshaped classroom work so drafting steps are shown alongside the finished piece.',
    },
  },
  department: {
    label: 'Department push',
    followUp: 'The tool came to you through your department. What happened when you looked at the worksheets for your class?',
    secondChoices: [
      { id: 'department-levels', text: 'When I read them through, the easier sheets were far too easy, and students would have seen at once who got which. I rewrote them as one sheet with optional steps.' },
      { id: 'department-reading', text: 'The reading levels were wrong for my students, so I adjusted every sheet myself before handing them out.' },
    ],
    deepProbe: 'After that, where do you draw the line on using it in your teaching?',
    thirdChoices: [
      { id: 'department-choose', text: 'I use it when I choose to, for tasks I pick, not because a prompt was shared.' },
      { id: 'department-grouping', text: 'I adapt materials with it, but I decide which tasks it is for and who gets which version.' },
    ],
    humanCode: 'Differentiation judgment',
    memo: 'The tool’s levels did not match the class. The teacher’s own knowledge of the students did the differentiating.',
    proposedCode: 'Professional discretion',
    modelReason: 'The answer keeps the decision about when to use the tool with the teacher.',
    theme: 'A shared prompt met the teacher’s judgment',
    summary:
      'Noor tried a prompt the department shared, reworked the generated worksheets for the class, and now decides when the tool is used.',
    firstAnswersSummary: 'Noor tried a prompt the department shared and reworked the generated worksheets before they fit the class.',
    interpretation:
      'The worksheets the shared prompt produced did not know the students, so differentiation still rested on the teacher.',
    hypothesis: 'When use is encouraged from above, do teachers keep the tool for tasks they would have chosen anyway?',
    nuance: 'The teacher still uses the tool. What changed is who decides.',
    contrastingReading: {
      ...CONTRASTING_MODEL,
      evidenceTurn: 6,
      theme: 'Adapting a shared prompt on the teacher’s terms',
      summary:
        'Noor tested a prompt shared by the department, reworked the generated worksheets for the class, and keeps the choice of when to use the tool.',
      interpretation:
        'Use moved from a shared department prompt to task-by-task discretion grounded in the teacher’s knowledge of the class.',
      markedTurn: 4,
      markedCode: 'Differentiation judgment',
      markedReason: 'The teacher judged that the generated worksheets mismatched the class and reworked them before class.',
    },
  },
} satisfies Record<string, DemoBranch>;

const INTERVIEWS = [
  seededInterview({
    number: 1,
    participant: 'Math teacher',
    reference: 'a51f0c37',
    exchanges: [
      [
        'Think of the first time you used a generative AI tool for a lesson. What were you trying to do?',
        'I needed worked examples on systems of equations at three levels for one class. It gave me twelve in under a minute.',
      ],
      [
        'What happened next with those twelve examples?',
        'Three of the twelve had a slip in the middle step. A student copying the method would have learned the slip, so I worked every one by hand.',
      ],
      [
        'Where do you now draw the line on using it in your teaching?',
        'It writes first drafts of examples. Students never see one I have not worked through myself.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Verification labor', memo: 'Fast to generate, slow to trust: every example was reworked by hand.' },
      { source: 'model', turn: 6, code: 'Teacher as gatekeeper', reason: 'The teacher stands between the generated examples and the students.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'Fast to write, slow to trust',
      summary: 'Generated worked examples saved drafting time, but each one needed checking by hand.',
      interpretation: 'In math a small error in a method gets copied, so the teacher’s checking is the condition for any use in class.',
      hypothesis: 'Do teachers in subjects where errors are harder to see check generated material less closely?',
      nuance: 'The teacher still uses the tool. The line is about who sees its output first.',
    },
  }),
  seededInterview({
    number: 2,
    participant: 'History teacher',
    reference: 'e8240b6d',
    exchanges: [
      [
        'Think of the first time generative AI came into your teaching. What was happening?',
        'A senior’s research paper on the causes of World War I cited a historian who does not exist. That was my first encounter.',
      ],
      [
        'What did you do about that paper?',
        'I asked the student to talk me through their sources. We rebuilt the bibliography together, and now every research paper has a short spoken check.',
      ],
      [
        'Where do you draw the line now?',
        'I chose to use it in class to show how it invents sources. I would not use it just because the school told us to.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Responding to suspected use', memo: 'A conversation, not a detector: the check on sources moved into speech.' },
      { source: 'model', turn: 6, code: 'Professional discretion', reason: 'The teacher separates use they chose from use set by the school.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'An invented source changed the assessment',
      summary: 'An invented citation in a research paper led the teacher to add a spoken check on sources.',
      interpretation: 'The response was about teaching, not catching: the teacher made source work something students show.',
      hypothesis: 'Does a spoken check change how students research, or only how they cite?',
      nuance: 'The teacher now uses the tool in class, on terms they set.',
    },
  }),
  seededInterview({
    number: 3,
    participant: 'School librarian',
    reference: '1d9a6e42',
    exchanges: [
      [
        'Think of the first time you used a generative AI tool with students or staff. What were you trying to do?',
        'A teacher asked me for a reading list on climate migration for a project. I asked the tool to suggest sources to save time.',
      ],
      [
        'What happened with the list it suggested?',
        'Half the books were real, two were real authors with invented titles, and one was a novel it called a report. I checked each one against the catalog.',
      ],
      [
        'Where do you now draw the line on using it?',
        'Students can use it to find search terms, then they search the catalog themselves. I want them to see where the tool stops.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Verification labor', memo: 'Checking every source against the catalog: the same labor the math teacher describes.' },
      { source: 'model', turn: 6, code: 'Making the process visible', reason: 'The librarian wants students to see the step between a suggestion and a checked source.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'Suggested sources need a catalog',
      summary: 'A generated reading list mixed real, altered and invented sources.',
      interpretation: 'The librarian’s check against the catalog became the step students now take themselves.',
      hypothesis: 'Do students who check suggestions against a catalog trust generated lists less, or check them better?',
      nuance: 'The librarian does not ban the tool. It comes before the search, not instead of it.',
    },
  }),
] as const;

const SEEDED_CONTRASTING_READINGS: Readonly<Record<number, DemoContrastingReading>> = {
  1: {
    ...CONTRASTING_MODEL,
    evidenceTurn: 6,
    theme: 'Drafting speed paired with personal sign-off',
    summary:
      'The math teacher uses generative AI to draft multi-level worked examples quickly while withholding every example until checked by hand.',
    interpretation:
      'A single slip in a worked example would teach the wrong method, so personal verification remains the gate before students see anything.',
    markedTurn: 6,
    markedCode: 'Teacher as gatekeeper',
    markedReason: 'The teacher permits generated drafts only after working through each example personally.',
  },
  2: {
    ...CONTRASTING_MODEL,
    evidenceTurn: 6,
    theme: 'Turning source fabrication into classroom instruction',
    summary:
      'After encountering a fabricated historian in a senior’s paper, the history teacher added a spoken source check and chose to demonstrate citation errors in class.',
    interpretation:
      'The teacher separates self-directed pedagogical use from school-wide directives.',
    markedTurn: 4,
    markedCode: 'Making the process visible',
    markedReason: 'Adding a spoken check on sources turns source verification into a visible part of every paper.',
  },
  3: {
    ...CONTRASTING_MODEL,
    evidenceTurn: 6,
    theme: 'Placing the tool ahead of the catalog',
    summary:
      'After finding invented titles and mislabeled books in a generated list, the librarian limits the tool to brainstorming search terms before catalog research.',
    interpretation:
      'Keeping the catalog search separate shows students the boundary between idea generation and verified holdings.',
    markedTurn: 4,
    markedCode: 'Verification labor',
    markedReason: 'Checking mixed real and invented suggestions against the catalog required reviewing every entry individually.',
  },
};

const SAMPLE_IMPORT: DemoSampleImport = {
  number: 5,
  participant: 'English department chair',
  sourceFile: 'dept-chair-interview.docx',
  reference: 'b47c1e93',
  exchanges: [
    [
      'Think of the first time generative AI came up in your department. What were you trying to decide?',
      'Mid-semester, two teachers asked whether students could use it to outline essays, while another teacher had banned it completely. We realized students were getting conflicting rules across the same hallway.',
    ],
    [
      'What happened when the department tried to write a shared policy?',
      'Drafting one rule for every grade fell apart in the first meeting. Ninth-grade paragraph practice and twelfth-grade seminar essays needed different boundaries, so we stopped trying to ban or mandate it from the top.',
    ],
    [
      'Where did your department settle on using it in teaching?',
      'We agreed that every teacher states on the assignment sheet what is allowed and requires one in-class drafting checkpoint. Having a shared habit mattered more than a single department rule.',
    ],
  ],
  suggestedPassage: {
    source: 'model',
    turn: 6,
    code: 'Department norm',
    reason: 'The chair describes a shared habit across classes rather than a top-down rule.',
    kept: false,
  },
  primaryReading: {
    evidenceTurn: 4,
    theme: 'One hallway needed shared habits, not one rule',
    summary:
      'Conflicting classroom rules prompted the department to draft a policy, but differences across grade levels pushed them toward shared expectations on each assignment instead.',
    interpretation:
      'A blanket policy could not span ninth-grade mechanics and twelfth-grade seminars, so coordination shifted to transparent assignment norms.',
    hypothesis:
      'Do assignment-level expectations reduce confusion for students when different grades need different boundaries?',
    nuance: 'The chair gave up on uniform rules without leaving teachers to coordinate alone.',
  },
  contrastingReading: {
    ...CONTRASTING_MODEL,
    evidenceTurn: 6,
    theme: 'Assignment-level expectations replace blanket policy',
    summary:
      'To resolve contradictory rules across English classes, the department settled on per-assignment disclosures and an in-class drafting checkpoint.',
    interpretation:
      'Requiring an in-class checkpoint gives every grade a common baseline while preserving teacher discretion over each assignment.',
    markedTurn: 4,
    markedCode: 'Professional discretion',
    markedReason:
      'The department dropped a single top-down rule because different grade levels needed different classroom boundaries.',
  },
};

/** The visitor's last answer, when it is one of the branch's own lines: a finding cites turn 6 only then. */
function scriptedLast(path: keyof typeof BRANCHES, turns: DemoInterview['turns']): boolean {
  return BRANCHES[path].thirdChoices.some((choice) => choice.text === turns[5]?.text);
}

const FINDINGS: readonly DemoFinding[] = [
  {
    id: 'checking',
    title: 'Generated material needs the teacher’s work before students see it',
    text: 'The math teacher reworked every generated example by hand. The librarian checked each suggested source against the catalog.',
    seedTurns: { 1: 4, 3: 4 },
    participantTurn: ({ path }) => path === 'planning' || path === 'department' ? 4 : undefined,
  },
  {
    id: 'visible',
    title: 'Teachers respond by making the work visible',
    text: 'The history teacher added a spoken check on sources. The librarian has students search the catalog after the tool suggests search terms.',
    seedTurns: { 2: 4, 3: 6 },
    participantTurn: ({ path }) => path === 'students' ? 4 : undefined,
  },
  {
    id: 'discretion',
    title: 'Teachers decide where the tool stops',
    text: 'The math teacher keeps generated examples from students until they are worked through. The history teacher uses it in class on their own terms, not because the school asked.',
    seedTurns: { 1: 6, 2: 6 },
    participantTurn: ({ path, turns }) => (path === 'planning' || path === 'department') && scriptedLast(path, turns) ? 6 : undefined,
  },
];

const TRANSCRIPT_QUESTIONS: readonly DemoTranscriptQuestion[] = [
  {
    id: 'verification-work',
    question: 'Where did checking AI output create extra work for teachers?',
    answer:
      'Teachers who generated classroom materials spent time checking every item against their subject standards before handing anything to students. Errors in worked steps, invented sources, and mismatched levels meant fast drafting still required manual review.',
    seedCitations: [
      {
        number: 1,
        turn: 4,
        note: 'Math teacher reworked all twelve worked examples by hand after three had a slip in the middle step.',
      },
      {
        number: 3,
        turn: 4,
        note: 'School librarian checked every suggested title against the catalog after finding altered and invented books.',
      },
    ],
    visitorCitation: (interview) => {
      if (interview.turns[3]?.speaker !== 'participant') return undefined;
      if (interview.path === 'planning') {
        return { turn: 4, note: 'Noor checked the generated warm-ups and spent most of the saved time fixing errors.' };
      }
      if (interview.path === 'department') {
        return { turn: 4, note: 'Noor reworked the generated worksheets because the levels did not fit the class.' };
      }
      return undefined;
    },
  },
  {
    id: 'boundaries-and-autonomy',
    question: 'How do teachers decide where generative AI stops in their classes?',
    answer:
      'Across the transcripts, teachers rarely adopt an all-or-nothing ban. Instead, they keep the tool behind their own review or restrict it to an early step, and they resist rules imposed without room for subject and grade-level judgment.',
    seedCitations: [
      {
        number: 1,
        turn: 6,
        note: 'Math teacher allows generated drafts only after working through each example personally.',
      },
      {
        number: 2,
        turn: 6,
        note: 'History teacher chose to demonstrate invented citations in class, while rejecting top-down mandates.',
      },
      {
        number: 3,
        turn: 6,
        note: 'School librarian limits students to finding search terms before searching the catalog themselves.',
      },
    ],
    visitorCitation: (interview) => {
      if (!interview.path || !scriptedLast(interview.path as keyof typeof BRANCHES, interview.turns)) {
        return undefined;
      }
      if (interview.path === 'planning') {
        return { turn: 6, note: 'Noor limits the tool to checked drafts and keeps it from interacting with students directly.' };
      }
      if (interview.path === 'students') {
        return { turn: 6, note: 'Noor makes students’ drafting steps visible rather than judging only the final piece.' };
      }
      if (interview.path === 'department') {
        return { turn: 6, note: 'Noor decides task by task when to use the tool rather than following a shared prompt.' };
      }
      return undefined;
    },
    importedCitation: {
      turn: 6,
      note: 'English department chair settled on assignment-level expectations and an in-class drafting checkpoint instead of a blanket rule.',
    },
  },
];

export const TEACHERS: DemoScript = {
  id: 'demo-study-teachers-ai',
  project: 'Teaching with generative AI',
  researcher: 'Kofi Mensah',
  date: Date.UTC(2026, 10, 18, 9, 0),
  participant: { name: 'Noor', number: 4, reference: '7c3e9b05' },
  protocol: PROTOCOL,
  firstChoices: FIRST_CHOICES,
  branches: BRANCHES,
  closingMessage: CLOSING_MESSAGE,
  interviews: INTERVIEWS,
  seededContrastingReadings: SEEDED_CONTRASTING_READINGS,
  sampleImport: SAMPLE_IMPORT,
  findings: FINDINGS,
  transcriptQuestions: TRANSCRIPT_QUESTIONS,
  link: { name: 'Staff panel', slug: 'staff-panel' },
  sample: ['planning', 'planning-checked', 'planning-drafts'],
};
