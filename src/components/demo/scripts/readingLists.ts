// The product-research study: why people save articles they rarely return to.
// Maya and every record here are fictional; no model wrote any of it.

import { seededInterview } from '../records';
import type { DemoBranch, DemoChoice, DemoFinding, DemoScript } from '../script';
import { DEMO_MODELS, LANGUAGES, type DemoProtocol } from '../study';

const GUIDE = [
  'Think about the last article you saved but did not finish. What made you save it?',
  'When you came back, what got in the way?',
  'What would help you decide whether to read it?',
] as const;

const PROTOCOL: DemoProtocol = {
  name: 'Reading lists people actually return to',
  ground: 'teal',
  researchQuestion: 'Why do people save articles they intend to read but rarely revisit?',
  languages: LANGUAGES,
  consent: {
    en: {
      clauses: [
        'This study asks why people save articles and what happens when they return to them.',
        'Taking part is your choice. You can finish at any time or leave and delete your answers.',
        'In this demo, your choices stay in this tab. The demo sends nothing and clears when you refresh.',
      ],
      acceptLabel: 'I agree — start interview',
    },
    es: {
      clauses: [
        'Este estudio analiza por qué las personas guardan artículos y qué ocurre cuando vuelven a ellos.',
        'Participar es tu decisión. Puedes terminar en cualquier momento o salir y borrar tus respuestas.',
        'En esta demostración, tus elecciones se quedan en esta pestaña. No se envían y se borran al recargar la página.',
      ],
      acceptLabel: 'Acepto — iniciar la entrevista',
    },
    zh: {
      clauses: [
        '本研究想了解人们为什么收藏文章，以及再次打开文章时会发生什么。',
        '是否参加由你决定。你可以随时结束访谈，也可以退出并删除回答。',
        '在此演示中，你的选择只保留在当前标签页，不会发送给任何人。刷新页面后，选择将被清除。',
      ],
      acceptLabel: '我同意，开始访谈',
    },
  },
  topicGuide: GUIDE,
  instructions: 'Ask about one saved article. Follow what the participant says before moving on. Ask one question at a time.',
  thankYou: {
    en: 'Thank you for sharing how you decide what to read and what to leave behind.',
    es: 'Gracias por contarnos cómo decides qué leer y qué dejar de lado.',
    zh: '感谢你分享自己如何决定读哪些文章、不读哪些文章。',
  },
  readingFocus:
    'Mark passages where participants describe why an article felt worth saving and what made returning to it feel like work.',
  codebook: [
    'Re-entry cost',
    'Borrowed obligation',
    'Backlog drift',
    'Context at save',
    'Permission to let go',
    'Quiet expiry',
  ],
  models: DEMO_MODELS,
  voice: 'Off',
};

const FIRST_CHOICES: readonly DemoChoice[] = [
  {
    id: 'project',
    path: 'project',
    text: 'It looked useful for a work project, but I did not have time then.',
  },
  {
    id: 'recommendation',
    path: 'recommendation',
    text: 'A colleague I trust said it changed how they thought about the topic.',
  },
  {
    id: 'curiosity',
    path: 'curiosity',
    text: 'The headline made me curious, but I was not ready to give it twenty minutes.',
  },
];

const CLOSING_MESSAGE =
  'That distinction is clear. In a live study, the researcher would compare this account with other interviews.';

const BRANCHES = {
  project: {
    label: 'Project context',
    followUp:
      'You saved it for a specific future use. When you came back, what got in the way?',
    secondChoices: [
      {
        id: 'project-context-lost',
        text: 'I had forgotten which project it was for, so opening it felt like work before the reading even started.',
      },
      {
        id: 'project-moved-on',
        text: 'I could not remember why I had saved it, and by then the project had moved on, so it felt obsolete.',
      },
    ],
    deepProbe:
      'The reason for saving had faded. If the tool could preserve one thing from that moment, what would help most?',
    thirdChoices: [
      {
        id: 'project-own-note',
        text: 'A one-line note in my own words: why it mattered and what I hoped to use it for.',
      },
      {
        id: 'project-question',
        text: 'The project name and the question I was trying to answer when I saved it.',
      },
    ],
    humanCode: 'Re-entry cost',
    memo: 'Notice that the obstacle comes before a single paragraph is read: reconstructing why the link is there costs energy.',
    proposedCode: 'Intent at save time',
    modelReason: 'Participant asks for the original purpose to travel with the saved link rather than a later reminder.',
    theme: 'Lost context creates re-entry work',
    summary:
      'Returning fails when the reason for saving disappears; keeping intent beside the link matters more than sending another reminder.',
    firstAnswersSummary: 'Maya saved the article for a work project, and by the time it was opened again the reason for saving it had faded.',
    interpretation:
      'Reconstructing why the link was saved becomes part of the cost of reading it, before a single paragraph is read.',
    hypothesis:
      'Capture a one-line statement of intended use when an article is saved, and show that line above the title on return.',
    nuance:
      'Maya is not asking for urgency or push notifications. She wants her original context restored when she chooses to read.',
  },
  recommendation: {
    label: 'Borrowed relevance',
    followUp:
      'The recommendation carried someone else’s judgment. What changed when you returned without them there?',
    secondChoices: [
      {
        id: 'recommendation-why',
        text: 'I remembered that they valued it, but not why they thought it mattered to me. It stayed on the list because I felt I owed them a read.',
      },
      {
        id: 'recommendation-obligation',
        text: 'I could not remember why they thought it fit me, so it felt like an obligation rather than my own choice.',
      },
    ],
    deepProbe:
      'The social reason stayed, but the personal reason weakened. What would help you decide whether it still deserves attention?',
    thirdChoices: [
      {
        id: 'recommendation-specific-note',
        text: 'A note from them about the specific idea, so I could read it or let it go without feeling I had let them down.',
      },
      {
        id: 'recommendation-dismiss',
        text: 'A quick way to say “not for me” without leaving it in the queue forever.',
      },
    ],
    humanCode: 'Borrowed obligation',
    memo: 'Social trust gets the link saved, then turns into quiet debt once the conversation around it is gone.',
    proposedCode: 'Permission to let go',
    modelReason: 'Participant separates respecting the colleague from keeping the article in a permanent queue.',
    theme: 'Borrowed relevance decays without a reason',
    summary:
      'A trusted colleague gets an article saved, yet without their specific reason the link later reads like an obligation.',
    firstAnswersSummary: 'Maya saved the article on a colleague’s word, and the colleague’s reason did not stay with it.',
    interpretation:
      'Social trust creates initial relevance, while an unexplained recommendation can later feel like an obligation rather than a choice.',
    hypothesis:
      'Keep the recommender’s one-sentence reason attached to the link and offer a guilt-free way to set it aside.',
    nuance:
      'Maya values her colleague’s taste while resisting a reading list that turns collegiality into homework.',
  },
  curiosity: {
    label: 'Fading curiosity',
    followUp:
      'Curiosity was enough to save it, but not enough to read it. What happened when you saw it again?',
    secondChoices: [
      {
        id: 'curiosity-moment-passed',
        text: 'Among everything else on the list, I could not remember the question that made the headline interesting.',
      },
      {
        id: 'curiosity-crowded-list',
        text: 'I had dozens of saved pieces, and nothing told me why this one had mattered.',
      },
    ],
    deepProbe:
      'The list kept the article but not the question behind it. What would make resurfacing feel useful instead of like backlog?',
    thirdChoices: [
      {
        id: 'curiosity-original-question',
        text: 'Show me the question I had when I saved it, and let the ones I never open fade away.',
      },
      {
        id: 'curiosity-expire',
        text: 'Let older items quietly expire instead of asking me to clear them one by one.',
      },
    ],
    humanCode: 'Backlog drift',
    memo: 'A flat list treats fleeting curiosity and urgent work identically, so everything ages into maintenance.',
    proposedCode: 'Quiet expiry',
    modelReason: 'Participant prefers low-intent saves to fade out automatically rather than requiring manual triage.',
    theme: 'Saved curiosity becomes undifferentiated backlog',
    summary:
      'A reading list keeps the article title while losing the question that sparked interest, turning curiosity into cleanup.',
    firstAnswersSummary: 'Maya saved the article on a moment’s curiosity, and nothing on the list kept the reason it had mattered.',
    interpretation:
      'The list kept the headline but not the question that made it worth saving, so seeing it again gave no reason to read it.',
    hypothesis:
      'Pair casual saves with the reader’s question or let unvisited curiosity links expire without inbox-style clearing.',
    nuance:
      'Extra reminders add guilt without recovering the moment that made the headline worth saving.',
  },
} satisfies Record<string, DemoBranch>;

const INTERVIEWS = [
  seededInterview({
    number: 1,
    participant: 'Product lead',
    reference: '9b2e4d10',
    exchanges: [
      [
        'Tell me about an article you saved for work but did not read.',
        'Our design lead sent me a piece on pricing interviews. I saved it for the renewal review, right before I ran into another meeting.',
      ],
      [
        'What happened when you opened the list before the review?',
        'The headline did not tell me which decision it belonged to. I opened the project notes to reconstruct why I had saved it, then ran out of time.',
      ],
      [
        'What would make that link useful now?',
        'Put “ask about failed renewals” next to the title. Otherwise, a link I promised a colleague I would read just feels like homework.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Re-entry cost', memo: 'The link led to a search through project notes before it led to reading.' },
      { source: 'model', turn: 6, code: 'Context at save', reason: 'The participant names the decision cue that should sit beside the title.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'The decision goes missing',
      summary: 'A link saved for a specific review lost its connection to the decision at hand.',
      interpretation: 'The title could identify the article, but not the work the reader needed it to do.',
      hypothesis: 'Would naming the decision at the point of saving make a link easier to use before a meeting?',
      nuance: 'The reader found the link. Finding it was not enough.',
    },
  }),
  seededInterview({
    number: 2,
    participant: 'Graduate seminar reader',
    reference: '3c7a8f52',
    exchanges: [
      [
        'What did you last save from your seminar?',
        'Someone in my cohort dropped an essay into the group chat and said we should all read it. I put it in my list with the assigned readings.',
      ],
      [
        'What was it like to see it there the following week?',
        'I did not want to be the one who had not read it. After class I still could not say what question I wanted it to answer.',
      ],
      [
        'Which of those saved links would you keep after the course?',
        'I would keep the articles I cited. Let the seminar links expire after we hand in the essays. Every old syllabus feels like another thing I owe.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Borrowed obligation', memo: 'Putting the essay next to assigned work made a recommendation feel like a requirement.' },
      { source: 'model', turn: 6, code: 'Quiet expiry', reason: 'The participant identifies a natural point to let uncited reading go.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'A recommendation becomes homework',
      summary: 'An essay from a peer entered the reading list as if it were assigned.',
      interpretation: 'The shared list made it easy to remember the expectation and hard to recover a personal reason to read.',
      hypothesis: 'Would separating assigned texts from peer recommendations change what gets opened after class?',
      nuance: 'The reader wants to keep what they cited, not throw out the whole list.',
    },
  }),
  seededInterview({
    number: 3,
    participant: 'Staff engineer',
    reference: '6e1d5a84',
    exchanges: [
      [
        'What did you save while you were working on a difficult problem?',
        'I bookmarked an article about tracing slow requests while I was on call. It went in the same list as design pieces I had saved on the train.',
      ],
      [
        'What got in the way when the same problem came up?',
        'There were sixty links in the list. I had to open five that looked alike because none said which error had led me to save it.',
      ],
      [
        'What would you want the list to do differently?',
        'Keep the work links with a reason attached. The rest can disappear after a month. I never clear the list by hand.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Backlog drift', memo: 'Articles saved for an incident become hard to find among links saved out of curiosity.' },
      { source: 'model', turn: 6, code: 'Permission to let go', reason: 'The participant wants only the links tied to work to remain indefinitely.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'One list hides different reasons to save',
      summary: 'The list made incident references look like articles saved in passing.',
      interpretation: 'Without a cue to the original error, the engineer had to reopen several links to find the one they needed.',
      hypothesis: 'Would saving the incident cue make the right article easier to distinguish next time?',
      nuance: 'The engineer wants longer retention for work links, not for everything.',
    },
  }),
] as const;

const FINDINGS: readonly DemoFinding[] = [
  {
    id: 'context',
    title: 'A title cannot tell you why you saved a link',
    text: 'The product lead had to search their notes. The engineer opened several similar links to recover the reason for saving.',
    seedTurns: { 1: 4, 3: 4 },
    participantTurn: ({ path }) => path === 'project' || path === 'curiosity' ? 4 : undefined,
  },
  {
    id: 'obligation',
    title: 'A recommendation can start to feel like an assignment',
    text: 'A promise to a colleague and an expectation in a seminar both kept articles on the list after the reason to read had faded.',
    seedTurns: { 1: 6, 2: 4 },
    participantTurn: ({ path }) => path === 'recommendation' ? 4 : undefined,
  },
  {
    id: 'expiry',
    title: 'Readers want different links to expire at different times',
    text: 'The seminar reader would keep what they cited. The engineer would keep links that still had a reason attached.',
    seedTurns: { 2: 6, 3: 6 },
    participantTurn: ({ path, turns }) => path === 'curiosity' && BRANCHES.curiosity.thirdChoices.some((choice) => choice.text === turns[5]?.text)
      ? 6
      : undefined,
  },
];

export const READING_LISTS: DemoScript = {
  id: 'demo-study-reading-lists',
  project: 'Reading habits project',
  researcher: 'Ana Silva',
  date: Date.UTC(2026, 11, 1, 10, 30),
  participant: { name: 'Maya', number: 4, reference: '4f8a2c91' },
  protocol: PROTOCOL,
  firstChoices: FIRST_CHOICES,
  branches: BRANCHES,
  closingMessage: CLOSING_MESSAGE,
  interviews: INTERVIEWS,
  findings: FINDINGS,
  link: { name: 'Reader panel', slug: 'reader-panel' },
  sample: ['project', 'project-context-lost', 'project-own-note'],
};
