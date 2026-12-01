import type { StudyFound } from '@/components/interviews/port';
import { STUDY_STATE_WORDS, studyGround, type StudyFrameProps } from '@/components/ui';
import type { Turn } from '@/lib/conversation/types';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Code, Protocol } from '@/lib/protocol/types';
import type { Memo, Passage, ResearcherDecision } from '@/lib/reading/types';
import type {
  CrossCaseRunStatus,
  CrossCaseView,
  InterviewListItem,
  MethodReply,
  Transcript,
} from '@/lib/storage/methods';

export type As = 'owner' | 'editor' | 'reader';
export type Fixture = 'day60' | 'deleted' | 'empty';

export const ANA: Person = {
  id: 'person-ana',
  email: 'ana.silva@uni.edu',
  name: 'Ana Silva',
  installationOwner: true,
};

export const BEN: Person = {
  id: 'person-ben',
  email: 'ben.okafor@uni.edu',
  name: 'Ben Okafor',
  installationOwner: false,
};

export const DANA: Person = {
  id: 'person-dana',
  email: 'dana.cho@uni.edu',
  name: 'Dana Cho',
  installationOwner: false,
};

export const ROLES: Record<As, { me: Person; role: ProjectRole }> = {
  owner: { me: ANA, role: 'owner' },
  editor: { me: BEN, role: 'write' },
  reader: { me: DANA, role: 'read' },
};

const T_BASE = Date.UTC(2026, 11, 2, 14, 30, 0);

const CODES: Code[] = [
  {
    id: 'code-origin',
    label: 'Origin of use',
    definition: 'How the participant first encountered or started using generative tools for coursework.',
    addedBy: ANA.id,
  },
  {
    id: 'code-quiet-verification',
    label: 'Quiet verification',
    definition: 'Checking generated output privately against notes or peers before relying on it.',
    addedBy: BEN.id,
  },
  {
    id: 'code-boundary',
    label: 'Where they draw the line',
    definition: 'Tasks the participant refuses to hand to a model.',
    addedBy: ANA.id,
  },
];

function makeTurns(pairs: ReadonlyArray<{ q: string; a: string }>): Turn[] {
  const out: Turn[] = [];
  let seq = 1;
  for (const pair of pairs) {
    out.push({
      seq,
      at: T_BASE + seq * 60_000,
      role: 'interviewer',
      text: pair.q,
      covered: [`q${seq}`],
      revisit: [],
      profile: [],
      concludes: false,
      execution: { release: '6.0.0', model: 'claude-sonnet-4-6-20260901', routedProvider: null },
    });
    seq += 1;
    out.push({
      seq,
      at: T_BASE + seq * 60_000,
      role: 'participant',
      text: pair.a,
      messageId: `msg-${seq}`,
    });
    seq += 1;
  }
  return out;
}

export interface SyntheticInterviewRecord {
  item: InterviewListItem;
  transcript: Transcript;
  readings: Extract<MethodReply<'listReadings'>, { status: 'readings' }>['readings'];
  passages: Passage[];
}

export interface SyntheticAnalysisDataset {
  projectId: string;
  projectName: string;
  found: StudyFound;
  interviews: SyntheticInterviewRecord[];
  decisions: ResearcherDecision[];
  comparisons: CrossCaseView[];
  comparisonRuns: CrossCaseRunStatus[];
  memos: Memo[];
  answers: ExplorationAnswer[];
  people: Person[];
}

function baseProtocol(name: string, codebook: Code[]): Protocol {
  const base = startingProtocol({
    name,
    researchQuestion: 'How do undergraduate students decide what coursework stays their own hand and what they check with AI?',
    languages: ['en'],
    model: { provider: 'claude', model: 'claude-sonnet-4-6' },
    readingLanguage: 'en',
  });
  return {
    ...base,
    ground: 'marigold',
    reading: {
      ...base.reading,
      codebook: codebook.map((c) => ({ ...c })),
    },
  };
}

export function buildDataset(fixture: Fixture): SyntheticAnalysisDataset {
  const studyId = fixture === 'empty' ? 'study-classroom-autumn' : 'study-classroom-spring';
  const projectId = 'proj-teaching-lab';
  const projectName = 'Teaching & Learning Lab';
  const protocol = baseProtocol(
    fixture === 'empty' ? 'Classroom AI, autumn' : 'Classroom AI, spring',
    fixture === 'empty' ? [] : CODES,
  );

  const found: StudyFound = {
    status: 'found',
    study: {
      id: studyId,
      projectId,
      revision: 3,
      collecting: 'open',
      createdAt: T_BASE - 86_400_000 * 14,
      updatedAt: T_BASE,
    },
    current: {
      studyId,
      revision: 3,
      createdAt: T_BASE,
      createdBy: { by: ANA.id },
      protocol,
    },
    people: [ANA, BEN, DANA],
  };

  if (fixture === 'empty') {
    return {
      projectId,
      projectName,
      found,
      interviews: [],
      decisions: [],
      comparisons: [],
      comparisonRuns: [],
      memos: [],
      answers: [],
      people: [ANA, BEN, DANA],
    };
  }

  const turns3 = makeTurns([
    {
      q: 'Tell me about the first time you used an AI tool on an assignment.',
      a: 'My lab partner showed it to me during week three when our thermodynamics problem set had six derivations.',
    },
    {
      q: 'What did you do with what it gave you?',
      a: 'I re-worked every algebra step on scrap paper before copying anything into my notebook, because it invents signs.',
    },
  ]);

  const turns12 = makeTurns([
    {
      q: 'Where did you pick up the habit of using it for practice questions?',
      a: 'It was for marking practice essays at midnight; my mentor handed me a prompt sheet from last term.',
    },
    {
      q: 'Is there anything you never put into it?',
      a: 'Never my seminar reflection. If it sounds polished in a way that is not mine, my tutor hears it immediately.',
    },
  ]);

  const turns28 = makeTurns([
    {
      q: 'How do you check whether an explanation it gives is right?',
      a: 'Honestly I paste the answer straight into our group chat and only check the textbook if someone calls it out.',
    },
  ]);

  const turns41 = makeTurns([
    {
      q: 'Tell me about your routine when starting a lab report.',
      a: 'I write the methods from my bench notes on Sunday afternoon and do not open any tools until formatting references.',
    },
  ]);

  const p3a: Passage = {
    id: 'p-3-1',
    interviewId: 'int-3',
    source: 'person',
    by: ANA.id,
    span: { turn: 2, start: 0, end: 105 },
    text: 'My lab partner showed it to me during week three when our thermodynamics problem set had six derivations.',
    code: { codeId: 'code-origin' },
  };
  const p3b: Passage = {
    id: 'p-3-2',
    interviewId: 'int-3',
    source: 'reading',
    readingId: 'rd-3-1',
    span: { turn: 4, start: 0, end: 86 },
    text: 'I re-worked every algebra step on scrap paper before copying anything into my notebook',
    code: { codeId: 'code-quiet-verification' },
    modelReason: 'Participant verifies every step privately on paper before trusting output.',
  };

  const p12a: Passage = {
    id: 'p-12-1',
    interviewId: 'int-12',
    source: 'reading',
    readingId: 'rd-12-1',
    span: { turn: 2, start: 48, end: 97 },
    text: 'my mentor handed me a prompt sheet from last term',
    code: { codeId: 'code-origin' },
    modelReason: 'Introduced through an older student’s prompt sheet.',
  };
  const p12b: Passage = {
    id: 'p-12-2',
    interviewId: 'int-12',
    source: 'person',
    by: BEN.id,
    span: { turn: 4, start: 0, end: 108 },
    text: 'Never my seminar reflection. If it sounds polished in a way that is not mine, my tutor hears it immediately.',
    code: { codeId: 'code-boundary' },
  };

  const p28a: Passage = {
    id: 'p-28-1',
    interviewId: 'int-28',
    source: 'reading',
    readingId: 'rd-28-1',
    span: { turn: 2, start: 9, end: 109 },
    text: 'I paste the answer straight into our group chat and only check the textbook if someone calls it out.',
    code: { proposed: 'Peer checking' },
    modelReason: 'Delegates checking to classmates in group chat rather than verifying privately.',
  };

  const interviewsAll: SyntheticInterviewRecord[] = [
    {
      item: {
        id: 'int-3',
        studyId,
        number: 3,
        completedAt: T_BASE - 300_000,
        ended: { sessionDigest: 'd3', how: 'concluded', at: T_BASE - 300_000 },
      },
      transcript: { kind: 'turns', revision: 3, language: 'en', turns: turns3 },
      readings: [
        {
          id: 'rd-3-1',
          interviewId: 'int-3',
          runId: 'run-3-1',
          summary: 'Introduced by a lab partner; checks algebra derivations by hand on scrap paper.',
          generation: 1,
          specRevision: 3,
          state: 'complete',
          execution: { release: '6.0.0', model: 'claude-sonnet-4-6-20260901', routedProvider: null },
          completedAt: T_BASE - 240_000,
        },
      ],
      passages: [p3a, p3b],
    },
    {
      item: {
        id: 'int-12',
        studyId,
        number: 12,
        completedAt: T_BASE - 200_000,
        ended: { sessionDigest: 'd12', how: 'concluded', at: T_BASE - 200_000 },
      },
      transcript: { kind: 'turns', revision: 3, language: 'en', turns: turns12 },
      readings: [
        {
          id: 'rd-12-1',
          interviewId: 'int-12',
          runId: 'run-12-1',
          summary: 'Uses a mentor’s prompt sheet for midnight practice essays while keeping seminar reflections strictly personal.',
          generation: 1,
          specRevision: 3,
          state: 'complete',
          execution: { release: '6.0.0', model: 'claude-sonnet-4-6-20260901', routedProvider: null },
          completedAt: T_BASE - 180_000,
        },
      ],
      passages: [p12a, p12b],
    },
    {
      item: {
        id: 'int-28',
        studyId,
        number: 28,
        completedAt: T_BASE - 120_000,
        ended: { sessionDigest: 'd28', how: 'finished', at: T_BASE - 120_000 },
      },
      transcript: { kind: 'turns', revision: 3, language: 'en', turns: turns28 },
      readings: [
        {
          id: 'rd-28-1',
          interviewId: 'int-28',
          runId: 'run-28-1',
          summary: 'Shares answers directly in a student group chat and checks the textbook only when challenged.',
          generation: 1,
          specRevision: 3,
          state: 'complete',
          execution: { release: '6.0.0', model: 'claude-sonnet-4-6-20260901', routedProvider: null },
          completedAt: T_BASE - 100_000,
        },
      ],
      passages: [p28a],
    },
    {
      item: {
        id: 'int-41',
        studyId,
        number: 41,
        completedAt: T_BASE - 60_000,
        ended: { sessionDigest: 'd41', how: 'concluded', at: T_BASE - 60_000 },
      },
      transcript: { kind: 'turns', revision: 3, language: 'en', turns: turns41 },
      readings: [],
      passages: [],
    },
  ];

  // Ben kept model suggestion p-3-2; p-12-1 and p-28-1 remain open suggestions!
  const decisions: ResearcherDecision[] = [
    {
      target: { kind: 'passage', passageId: 'p-3-2' },
      change: { kind: 'set-code', code: { codeId: 'code-quiet-verification' } },
      version: 1,
      by: BEN.id,
      at: T_BASE - 90_000,
    },
  ];

  const interviews = fixture === 'deleted'
    ? interviewsAll.filter((entry) => entry.item.id !== 'int-28')
    : interviewsAll;

  const comparisonPassages = [
    { id: p3a.id, interviewId: 'int-3', text: p3a.text, code: p3a.code },
    { id: p3b.id, interviewId: 'int-3', text: p3b.text, code: p3b.code },
    { id: p12a.id, interviewId: 'int-12', text: p12a.text, code: p12a.code },
    { id: p12b.id, interviewId: 'int-12', text: p12b.text, code: p12b.code },
    ...(fixture === 'deleted' ? [] : [{ id: p28a.id, interviewId: 'int-28', text: p28a.text, code: p28a.code }]),
  ];

  const comparisonSources = [
    { interviewId: 'int-3', passageIds: ['p-3-1', 'p-3-2'] },
    { interviewId: 'int-12', passageIds: ['p-12-1', 'p-12-2'] },
    ...(fixture === 'deleted' ? [] : [{ interviewId: 'int-28', passageIds: ['p-28-1'] }]),
    { interviewId: 'int-41', passageIds: [] },
  ];

  const comparisons: CrossCaseView[] = [
    {
      reading: {
        id: 'cc-spring-1',
        studyId,
        runId: 'run-cc-1',
        patterns: [
          {
            id: '1',
            heading: 'Private verification before anything bears the student’s name',
            centralIdea:
              'Students who adopt prompts from lab partners or mentors still check algebra steps by hand and keep voice-heavy reflections out of the tool.',
            supporting: ['p-3-2', 'p-12-2'],
            challenging: fixture === 'deleted' ? [] : ['p-28-1'],
          },
          {
            id: '2',
            heading: 'Peer hand-me-down prompts rather than official course guidance',
            centralIdea:
              'Entry into tool use comes horizontally from lab partners and older students’ prompt sheets during crunch weeks.',
            supporting: ['p-3-1', 'p-12-1'],
            challenging: [],
          },
        ],
        divergences: [
          {
            topic: 'Who checks whether a generated explanation holds up',
            positions: [
              { description: 'Re-works derivations privately on scrap paper before recording.', passages: ['p-3-2'] },
              ...(fixture === 'deleted'
                ? []
                : [{ description: 'Posts unverified output to a group chat and waits for peers to flag mistakes.', passages: ['p-28-1'] }]),
            ],
          },
        ],
        limitations: [
          'Interview 41 had no marked passages yet, so its bench-notes workflow is not represented in these pattern counts.',
        ],
      },
      sources: comparisonSources,
      passages: comparisonPassages,
      specRevision: 3,
      execution: { release: '6.0.0', model: 'claude-sonnet-4-6-20260901', routedProvider: null },
      completedAt: T_BASE - 30_000,
      deletedInterviews: fixture === 'deleted' ? 1 : 0,
    },
  ];

  const memos: Memo[] = [
    {
      id: 'memo-study-1',
      studyId,
      target: { kind: 'study' },
      by: ANA.id,
      at: T_BASE - 20_000,
      editedAt: null,
      text: 'Compare Interview 41’s bench-note habit with Interview 3’s scrap-paper derivations once Dana finishes reading.',
    },
  ];

  const answers: ExplorationAnswer[] = [
    {
      id: 'ask-1',
      studyId,
      question: 'When do participants mention tutors, lab partners or classmates?',
      scope: {
        studyId,
        selection: {},
        sources: interviews.map((i) => ({ interviewId: i.item.id, studyRevision: 3, contentHash: 'a'.repeat(64) })),
        totalSaved: interviews.length,
        selectedCount: interviews.length,
        excludedCount: 0,
        unknownProfileCount: 0,
        pendingAnalysisCount: 0,
        sourceFingerprint: 'b'.repeat(64),
      },
      createdAt: T_BASE - 15_000,
      updatedAt: T_BASE - 10_000,
      status: 'complete',
      requestFingerprint: 'c'.repeat(64),
      execution: {
        provider: 'claude',
        requestedModel: 'claude-sonnet-4-6',
        model: 'claude-sonnet-4-6-20260901',
      },
      result: {
        answer:
          'Peers introduce prompts and act as a fast check in group chats, whereas tutors appear as readers who would immediately notice an unnatural voice in reflective writing.',
        findings: [
          {
            heading: 'Peers share workflows; tutors anchor personal voice',
            interpretation:
              'Lab partners and mentors pass along prompts, while concern about a tutor hearing an artificial tone keeps seminar reflections handwritten.',
            supporting: [
              {
                interviewId: 'int-12',
                turnIndex: 4,
                quote: 'If it sounds polished in a way that is not mine, my tutor hears it immediately.',
              },
            ],
            challenging: [],
            uncertain: [],
          },
        ],
        limitations: ['Based on four spring-term interviews from one faculty.'],
      },
    },
  ];

  return {
    projectId,
    projectName,
    found,
    interviews,
    decisions,
    comparisons,
    comparisonRuns: [],
    memos,
    answers,
    people: [ANA, BEN, DANA],
  };
}

export function frameFor(dataset: SyntheticAnalysisDataset, as: As): Omit<StudyFrameProps, 'actions' | 'children'> {
  const { study, current } = dataset.found;
  return {
    studyId: study.id,
    studyName: current.protocol.name,
    ground: studyGround(study.id, current.protocol.ground),
    project: { name: dataset.projectName, href: `/projects/${dataset.projectId}` },
    place: 'analysis',
    heading: 'Analysis',
    role: ROLES[as].role,
    state: STUDY_STATE_WORDS[study.collecting],
  };
}
