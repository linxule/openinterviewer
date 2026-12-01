import type { DemoEnding, DemoInterview, DemoPath, DemoTurn } from './records';
import { TOPIC_GUIDE, type DemoLanguage, type DemoProtocol } from './study';

export const MAYA_NUMBER = 4;
const MAYA_REFERENCE = '4f8a2c91';
export const QUESTION_COUNT = 3;

const CLOSING_MESSAGE =
  'That distinction is clear. In a live study, the researcher would compare this account with other interviews. Switch to the researcher reading to see how human marks and model suggestions sit on these turns.';

export interface DemoChoice {
  id: string;
  text: string;
  path?: DemoPath;
}

interface DemoBranch {
  label: string;
  followUp: string;
  secondChoices: DemoChoice[];
  deepProbe: string;
  thirdChoices: DemoChoice[];
  humanCode: string;
  memo: string;
  proposedCode: string;
  modelReason: string;
  theme: string;
  summary: string;
  interpretation: string;
  hypothesis: string;
  nuance: string;
}

const FIRST_CHOICES: DemoChoice[] = [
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

export const BRANCHES: Record<DemoPath, DemoBranch> = {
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
    interpretation:
      'Reconstructing purpose becomes part of the cost of reading, so the saved item feels like unfinished administrative work.',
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
        text: 'I remembered that they valued it, but not why they thought it mattered to me.',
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
        text: 'A note from them about the specific idea they wanted me to notice.',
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
        text: 'I could not remember the question that made the headline interesting once the original moment had passed.',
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
        text: 'Show me the question I had when I saved it, not just the title.',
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
    interpretation:
      'The participant does not need more resurfacing; they need the original spark restored or permission for the item to disappear.',
    hypothesis:
      'Pair casual saves with the reader’s question or let unvisited curiosity links expire without inbox-style clearing.',
    nuance:
      'Extra reminders add guilt without recovering the moment that made the headline worth saving.',
  },
};

export interface MayaRun {
  path: DemoPath | null;
  language: DemoLanguage;
  exchanges: readonly { question: string; answer: string }[];
  nextQuestion: string;
}

export function startMaya(language: DemoLanguage, guide: DemoProtocol['topicGuide']): MayaRun {
  return { path: null, language, exchanges: [], nextQuestion: guide[0].trim() ? guide[0] : TOPIC_GUIDE[0] };
}

export function mayaChoices(run: MayaRun): readonly DemoChoice[] {
  if (!run.path) return FIRST_CHOICES;
  const branch = BRANCHES[run.path];
  return run.exchanges.length === 1 ? branch.secondChoices : branch.thirdChoices;
}

export function answerMaya(run: MayaRun, choice: DemoChoice, guide: DemoProtocol['topicGuide']): MayaRun {
  const path = run.path ?? choice.path;
  if (!path) return run;

  const branch = BRANCHES[path];
  const exchanges = [...run.exchanges, { question: run.nextQuestion, answer: choice.text }];
  const index = exchanges.length;
  const edited = guide[index];
  // Keep the original adaptive probes until the researcher edits the relevant guide question.
  const scripted = [branch.followUp, branch.deepProbe, CLOSING_MESSAGE][index - 1];
  const nextQuestion = edited?.trim() && edited !== TOPIC_GUIDE[index] ? edited : scripted;
  return { ...run, path, exchanges, nextQuestion };
}

export function mayaTurns(run: MayaRun): DemoTurn[] {
  return [
    ...run.exchanges.flatMap(({ question, answer }): DemoTurn[] => [
      { speaker: 'interviewer', text: question },
      { speaker: 'participant', text: answer },
    ]),
    { speaker: 'interviewer', text: run.nextQuestion },
  ];
}

export function keepMaya(run: MayaRun, ending: DemoEnding): DemoInterview {
  const interview: DemoInterview = {
    number: MAYA_NUMBER,
    participant: 'Maya',
    reference: MAYA_REFERENCE,
    language: run.language,
    ending,
    path: run.path ?? undefined,
    turns: mayaTurns(run),
    passages: [],
    memos: [],
  };
  if (!run.path || run.exchanges.length < 2) return interview;

  const branch = BRANCHES[run.path];
  const complete = ending === 'concluded';
  return {
    ...interview,
    passages: [
      { source: 'person', turn: 4, code: branch.humanCode, memo: branch.memo },
      ...(complete ? [{
        source: 'model' as const, turn: 6, code: branch.proposedCode, reason: branch.modelReason, kept: false,
      }] : []),
    ],
    reading: {
      evidenceTurn: 4,
      theme: branch.theme,
      summary: complete ? branch.summary : 'The interview ended before Maya answered what would help her return.',
      interpretation: branch.interpretation,
      hypothesis: complete ? branch.hypothesis : undefined,
      nuance: complete ? branch.nuance : undefined,
    },
  };
}

export function sampleMaya(language: DemoLanguage, guide: DemoProtocol['topicGuide']): DemoInterview {
  const choices = [FIRST_CHOICES[0], BRANCHES.project.secondChoices[0], BRANCHES.project.thirdChoices[0]];
  const run = choices.reduce((current, choice) => answerMaya(current, choice, guide), startMaya(language, guide));
  return keepMaya(run, 'concluded');
}

