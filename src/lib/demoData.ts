// Synthetic records seeded by Installation, separate from the public in-memory demo.
import { DEFAULT_GEMINI_MODEL } from '@/types';
import type { Ending, Execution, Session, Turn } from '@/lib/conversation/types';
import type { Protocol } from '@/lib/protocol/types';
import { locateQuote } from '@/lib/reading/locate';
import { effectivePassages, type EffectivePassage, type ModelPassage, type PersonPassage } from '@/lib/reading/passages';
import type { CrossCaseReading, Memo, ResearcherDecision, Span } from '@/lib/reading/types';
import { RELEASE } from '@/lib/release';
import { SAMPLE_STUDY_ID } from './sampleFixtures';

export const SAMPLE_STUDY_NAME = 'When AI Enters Craft Work: Professional Judgment in Daily Practice';
export const SAMPLE_INTERVIEW_COUNT = 4;

const SAMPLE_LINK_ID = 'c0a1e57011000000000000000000000000000000000000000000000000000001';
const SAMPLE_LINK_LABEL = 'Practitioner panel (sample)';
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export interface SampleSeededInterview {
  id: string;
  number: number;
  session: Session & { ended: { at: number; how: Ending } };
  turns: Turn[];
  readingRun: {
    id: string;
    claimNonce: string;
    allocatedAt: number;
    completedAt: number;
    execution: Execution;
  };
  reading: {
    id: string;
    summary: string;
    passages: ModelPassage[];
  };
  humanPassages: PersonPassage[];
}

export interface SampleStudyFixture {
  studyId: string;
  createdAt: number;
  updatedAt: number;
  protocol: Protocol;
  link: {
    id: string;
    label: string;
    createdAt: number;
  };
  interviews: SampleSeededInterview[];
  decisions: ResearcherDecision[];
  crossCase: {
    runId: string;
    claimNonce: string;
    allocatedAt: number;
    completedAt: number;
    execution: Execution;
    sources: Array<{ interviewId: string; passages: EffectivePassage[] }>;
    reading: CrossCaseReading;
  };
  memos: Memo[];
}

function mustLocate(turns: readonly Turn[], turn: number, quote: string): Span {
  const span = locateQuote(turns, turn, quote);
  if (!span || turns[span.turn - 1]?.text.slice(span.start, span.end) !== quote) {
    throw new Error(`Sample quote did not locate uniquely at turn ${turn}: ${quote}`);
  }
  return span;
}

function buildTurns(
  interviewSlot: number,
  startedAt: number,
  execution: Execution,
  exchanges: ReadonlyArray<
    | {
        role: 'interviewer';
        text: string;
        covered?: string[];
        revisit?: number[];
        profile?: Extract<Turn, { role: 'interviewer' }>['profile'];
        concludes?: boolean;
      }
    | {
        role: 'participant';
        text: string;
      }
  >,
): Turn[] {
  let participantIndex = 0;
  return exchanges.map((entry, idx): Turn => {
    const seq = idx + 1;
    const at = startedAt + idx * 2 * MINUTE_MS;
    if (entry.role === 'participant') {
      participantIndex += 1;
      const msgHex = (interviewSlot * 100 + participantIndex).toString(16).padStart(4, '0');
      return {
        seq,
        at,
        role: 'participant',
        text: entry.text,
        messageId: `01960000-0000-4000-8000-00000000${msgHex}`,
      };
    }
    return {
      seq,
      at,
      role: 'interviewer',
      text: entry.text,
      covered: entry.covered ?? [],
      revisit: entry.revisit ?? [],
      profile: entry.profile ?? [],
      concludes: entry.concludes ?? false,
      execution,
    };
  });
}

export function buildSampleStudyFixture(authorId: string, now: number): SampleStudyFixture {
  const anchor = now >= 7 * DAY_MS ? now : 7 * DAY_MS;
  const shift = now - anchor;
  const at = (offsetFromAnchor: number) => Math.max(0, anchor + offsetFromAnchor + shift);

  const studyCreatedAt = at(-6 * DAY_MS);
  const studyUpdatedAt = at(-1 * DAY_MS);
  const modelChoice = { provider: 'gemini' as const, model: DEFAULT_GEMINI_MODEL };
  const execution: Execution = {
    release: RELEASE,
    model: DEFAULT_GEMINI_MODEL,
    routedProvider: null,
  };

  const protocol: Protocol = {
    name: SAMPLE_STUDY_NAME,
    ground: 'forest',
    description:
      'Semi-structured interviews with experienced practitioners across product management, clinical software design, journalism, and structural engineering on what they delegate to language models, where they draw refusal boundaries, and what happens to professional judgment over time.',
    researchQuestion:
      'How do experienced practitioners decide which parts of their craft to delegate to AI tools and which parts must remain their own manual work?',
    topicAreas: [
      'Concrete recent episodes',
      'Refusal boundaries and accountability',
      'Skill fluency and authorship',
      'Workplace norms and disclosure',
    ],
    languages: ['en'],
    consent: {
      label: { en: 'Research consent' },
      blocks: [
        {
          text: {
            en: 'You are invited to take part in a qualitative study on how experienced practitioners use or refuse AI tools in everyday work. Taking part is voluntary.',
          },
        },
        {
          text: {
            en: 'An automated interviewer conducts this conversation using a language model configured for this study installation. Your answers are saved on the server as you send each turn.',
          },
        },
        {
          text: {
            en: 'You can skip any question, choose Finish at any point to keep what you have shared so far, or choose Leave and delete to erase your answers immediately.',
          },
        },
        {
          text: {
            en: 'Direct personal and employer identifiers are removed before excerpts appear in reports or teaching materials. Only members of this research project can read the stored transcripts.',
          },
        },
      ],
      acceptLabel: { en: 'I understand and agree to take part' },
    },
    guide: [
      {
        id: 'open-craft',
        kind: 'opening',
        text: 'Ask what their day-to-day work involves and how long they have practised their craft.',
        probes: ['Listen for what careful work looks like in their role before asking about AI tools.'],
      },
      {
        id: 'role',
        kind: 'profile',
        field: {
          label: 'Role',
          extractionHint: 'Current job title or craft discipline',
          required: true,
        },
      },
      {
        id: 'years_in_practice',
        kind: 'profile',
        field: {
          label: 'Years in practice',
          extractionHint: 'Approximate years working in their profession',
          required: true,
        },
      },
      {
        id: 'ai_use_pattern',
        kind: 'profile',
        field: {
          label: 'AI use pattern',
          extractionHint: 'How regularly they currently use AI tools in their work',
          required: true,
          options: ['Daily', 'Several times a week', 'Rarely or selectively', 'Stopped after trying'],
        },
      },
      {
        id: 'recent-episode',
        kind: 'question',
        text: 'Ask for one concrete piece of work from the past two weeks where an AI tool entered the process, or where they considered using one and decided against it.',
        probes: [
          'Ask what they kept from the output versus what they rewrote.',
          'Ask how they checked whether the output could be trusted.',
        ],
      },
      {
        id: 'refusal-line',
        kind: 'question',
        text: 'Ask where they draw the line between tasks a model handles acceptably and work they insist on doing by hand.',
        probes: ['When they state a general rule, ask for an occasion when crossing that line went badly or nearly did.'],
      },
      {
        id: 'norms-and-disclosure',
        kind: 'question',
        text: 'Ask how colleagues, clients, or readers treat AI-assisted work in their setting, including whether people talk about it openly.',
        probes: ['Explore any gap between leadership encouragement and everyday peer norms.'],
      },
      {
        id: 'close-anything-else',
        kind: 'closing',
        text: 'Ask whether there is an aspect of working alongside — or refusing — these tools that we have not covered and that they want on the record.',
        probes: [],
      },
    ],
    instructions: [
      {
        title: 'Conduct and follow-up',
        text: 'Ask one question at a time. Follow the guide, but do not ask about something the participant has already explained. When an answer stays abstract, ask for a specific recent occasion. Use the participant’s own terms rather than introducing academic vocabulary. If they decline a topic, move on.',
      },
      {
        title: 'Direct, non-flattering tone',
        text: 'Keep questions concise and plain. Do not praise answers as fascinating or insightful before asking the next question.',
      },
    ],
    thankYou: {
      en: 'Thank you for giving a concrete account of your work. Your interview has been saved to the study.',
    },
    researcherContact: 'craft-study@example.edu',
    voice: 'off',
    unfinished: 'keep',
    models: {
      interview: modelChoice,
      reading: modelChoice,
      crossCase: modelChoice,
      explore: modelChoice,
    },
    conversationReasoning: 'low',
    reading: {
      focus:
        'Mark concrete episodes showing what practitioners delegate, where they draw refusal boundaries, how repeated model use affects craft fluency or ownership, and how workplace or client norms shape disclosure.',
      language: 'en',
      codebook: [
        {
          id: 'code-delegated-scaffolding',
          label: 'Delegated scaffolding',
          definition: 'Using a model to clear sorting, structural framing, or blank-page setup before applying human judgment.',
          addedBy: authorId,
        },
        {
          id: 'code-refusal-boundary',
          label: 'Refusal boundary',
          definition: 'Explicit line where the practitioner keeps work manual because accountability, harm, or relational care cannot be delegated.',
          addedBy: authorId,
        },
        {
          id: 'code-skill-erosion',
          label: 'Skill and ownership drift',
          definition: 'Perceived dulling of craft fluency or weakened sense of authorship when repairing generated prose instead of composing from scratch.',
          addedBy: authorId,
        },
        {
          id: 'code-unspoken-norm',
          label: 'Unspoken disclosure norm',
          definition: 'Mismatch between official encouragement to adopt AI and quiet reluctance to disclose AI assistance to peers, clients, or audiences.',
          addedBy: authorId,
        },
      ],
    },
  };

  // ---- Interview 1: Elena (Staff Product Manager, B2B payments, 9 years, Daily) ----
  const s1Digest = 'c0a1e57022000000000000000000000000000000000000000000000000000001';
  const i1Id = `session-${s1Digest}`;
  const i1Start = at(-5 * DAY_MS);
  const i1Turns = buildTurns(1, i1Start, execution, [
    {
      role: 'interviewer',
      text: 'To begin, what does your day-to-day work involve, and how long have you been practising in this role?',
    },
    {
      role: 'participant',
      text: 'I am a staff product manager at a B2B payments company, nine years in product overall. Most of my week is translating messy merchant disputes, compliance rules, and ledger constraints into specs our engineering team can build safely.',
    },
    {
      role: 'interviewer',
      text: 'Think of one specific piece of work from the past two weeks where an AI tool entered that process. What did you hand to it, and what did you do yourself?',
      covered: ['open-craft'],
      profile: [
        { fieldId: 'role', value: 'Staff Product Manager', status: 'extracted' },
        { fieldId: 'years_in_practice', value: '9 years', status: 'extracted' },
      ],
    },
    {
      role: 'participant',
      text: 'Last Tuesday I had 180 merchant support tickets about payout holds. I used a model every morning that week to cluster failure modes and draft the skeleton of the spec, which cut three days of sorting down to one afternoon. Then I threw away its proposed policy rules and wrote the hold thresholds by hand against our risk ledger.',
    },
    {
      role: 'interviewer',
      text: 'Where do you draw that line more broadly — and was there a moment when letting the model cross into policy or external wording went wrong?',
      covered: ['recent-episode'],
      profile: [{ fieldId: 'ai_use_pattern', value: 'Daily', status: 'extracted' }],
    },
    {
      role: 'participant',
      text: 'Six months ago I let a model draft a merchant incident notice during an ACH delay. The prose sounded calm and reassuring, and in review I caught that it quietly promised we would waive wire-reversal fees we contractually pass through. Since that afternoon, anything that commits money or apologizes to a customer gets written line by line by a person.',
    },
    {
      role: 'interviewer',
      text: 'How has leaning on it for the early sorting and spec skeletons affected your own craft or how your team works together?',
      covered: ['refusal-line'],
    },
    {
      role: 'participant',
      text: 'Two things happened at once. When I open a blank document without a prompt now, my first twenty minutes feel noticeably stiffer, like a muscle I stopped warming up. And on the team, our VP praises speed, yet I sometimes hold a finished spec until the next morning so engineers do not feel I am dumping machine-paced work onto their queue.',
    },
    {
      role: 'interviewer',
      text: 'Before we close, is there anything else about working alongside these tools that we have not touched on and that you want on the record?',
      covered: ['norms-and-disclosure'],
    },
    {
      role: 'participant',
      text: 'Only that people talk as if judgment happens solely at the end when you review output. In product work, half of your judgment comes from reading the raw complaints yourself, so I force myself to read twenty unclustered tickets before I ever run a summary.',
    },
    {
      role: 'interviewer',
      text: 'Thank you for walking through those concrete examples. That concludes our interview.',
      covered: ['close-anything-else'],
      concludes: true,
    },
  ]);
  const i1End = i1Turns[i1Turns.length - 1].at;
  const r1Id = '01960000-0000-4000-8000-000000000301';
  const pI1M1 = '01960000-0000-4000-8000-000000000501';
  const pI1M2 = '01960000-0000-4000-8000-000000000502';
  const pI1M3 = '01960000-0000-4000-8000-000000000503';
  const pI1P1 = '01960000-0000-4000-8000-000000000504';
  const pI1P2 = '01960000-0000-4000-8000-000000000505';
  const r1Passages: ModelPassage[] = [
    {
      id: pI1M1,
      interviewId: i1Id,
      readingId: r1Id,
      source: 'reading',
      span: mustLocate(
        i1Turns,
        4,
        'I used a model every morning that week to cluster failure modes and draft the skeleton of the spec, which cut three days of sorting down to one afternoon.',
      ),
      text: 'I used a model every morning that week to cluster failure modes and draft the skeleton of the spec, which cut three days of sorting down to one afternoon.',
      code: { codeId: 'code-delegated-scaffolding' },
      modelReason: 'Delegates ticket clustering and structural outline before manual policy specification.',
    },
    {
      id: pI1M2,
      interviewId: i1Id,
      readingId: r1Id,
      source: 'reading',
      span: mustLocate(
        i1Turns,
        6,
        'Since that afternoon, anything that commits money or apologizes to a customer gets written line by line by a person.',
      ),
      text: 'Since that afternoon, anything that commits money or apologizes to a customer gets written line by line by a person.',
      code: { codeId: 'code-refusal-boundary' },
      modelReason: 'Hard manual rule triggered by a near-miss fee commitment in an incident notice.',
    },
    {
      id: pI1M3,
      interviewId: i1Id,
      readingId: r1Id,
      source: 'reading',
      span: mustLocate(
        i1Turns,
        2,
        'I am a staff product manager at a B2B payments company, nine years in product overall.',
      ),
      text: 'I am a staff product manager at a B2B payments company, nine years in product overall.',
      code: { codeId: 'code-delegated-scaffolding' },
      modelReason: 'Background role context for product specification work.',
    },
  ];
  const i1HumanPassages: PersonPassage[] = [
    {
      id: pI1P1,
      interviewId: i1Id,
      source: 'person',
      by: authorId,
      span: mustLocate(
        i1Turns,
        8,
        'When I open a blank document without a prompt now, my first twenty minutes feel noticeably stiffer, like a muscle I stopped warming up.',
      ),
      text: 'When I open a blank document without a prompt now, my first twenty minutes feel noticeably stiffer, like a muscle I stopped warming up.',
      code: { codeId: 'code-skill-erosion' },
    },
    {
      id: pI1P2,
      interviewId: i1Id,
      source: 'person',
      by: authorId,
      span: mustLocate(
        i1Turns,
        8,
        'I sometimes hold a finished spec until the next morning so engineers do not feel I am dumping machine-paced work onto their queue.',
      ),
      text: 'I sometimes hold a finished spec until the next morning so engineers do not feel I am dumping machine-paced work onto their queue.',
      code: { codeId: 'code-unspoken-norm' },
    },
  ];

  // ---- Interview 2: Marcus (Principal UX Designer, hospital scheduling, 14 years) ----
  const s2Digest = 'c0a1e57022000000000000000000000000000000000000000000000000000002';
  const i2Id = `session-${s2Digest}`;
  const i2Start = at(-4 * DAY_MS);
  const i2Turns = buildTurns(2, i2Start, execution, [
    {
      role: 'interviewer',
      text: 'Could you describe what your day-to-day design work looks like and how long you have been doing it?',
    },
    {
      role: 'participant',
      text: 'Fourteen years in interaction design, the past five as principal UX designer on inpatient scheduling software for regional hospitals. I sit between charge nurses, union shift rules, and our frontend team.',
    },
    {
      role: 'interviewer',
      text: 'Walk me through a concrete task from the past couple of weeks where an AI tool came into your workflow — or where you deliberately kept it out.',
      covered: ['open-craft'],
      profile: [
        { fieldId: 'role', value: 'Principal UX Designer', status: 'extracted' },
        { fieldId: 'years_in_practice', value: '14 years', status: 'extracted' },
      ],
    },
    {
      role: 'participant',
      text: 'A few times a week I use a model before stakeholder workshops to spin up ten rough microcopy and table-density variants for shift-swap alerts. Walking into a room with ten disposable options instead of two polished mocks lowered everyone’s defensiveness; charge nurses cross things out right on screen because nothing looks precious.',
    },
    {
      role: 'interviewer',
      text: 'Where do you stop and keep the design work strictly manual?',
      covered: ['recent-episode'],
      profile: [{ fieldId: 'ai_use_pattern', value: 'Several times a week', status: 'extracted' }],
    },
    {
      role: 'participant',
      text: 'Handoff safety states and escalation flows. Last month a junior designer prompted a clean summary card for ward transfers that collapsed two pending pharmacy checks into one green badge. A model has never stood at a nurses’ station at 6 AM watching someone read a screen mid-interruption, so safety states stay hand-drawn against observed ward routines.',
    },
    {
      role: 'interviewer',
      text: 'How do peers and clinical stakeholders talk about AI-assisted design work on your team?',
      covered: ['refusal-line'],
    },
    {
      role: 'participant',
      text: 'Inside the design team we swap prompt tricks openly for synthetic test data, though our hospital buyers are allergic to the phrase AI-generated, so in client decks we just call them early layout explorations. Is there anything else? Just that speed in exploration only helps if you spend the saved hours in the hospital corridor.',
    },
    {
      role: 'interviewer',
      text: 'Thank you — that gives a clear picture of both sides of your workflow.',
      covered: ['norms-and-disclosure', 'close-anything-else'],
      concludes: true,
    },
  ]);
  const i2End = i2Turns[i2Turns.length - 1].at;
  const r2Id = '01960000-0000-4000-8000-000000000302';
  const pI2M1 = '01960000-0000-4000-8000-000000000506';
  const pI2M2 = '01960000-0000-4000-8000-000000000507';
  const pI2M3 = '01960000-0000-4000-8000-000000000508';
  const r2Passages: ModelPassage[] = [
    {
      id: pI2M1,
      interviewId: i2Id,
      readingId: r2Id,
      source: 'reading',
      span: mustLocate(
        i2Turns,
        4,
        'A few times a week I use a model before stakeholder workshops to spin up ten rough microcopy and table-density variants for shift-swap alerts.',
      ),
      text: 'A few times a week I use a model before stakeholder workshops to spin up ten rough microcopy and table-density variants for shift-swap alerts.',
      code: { codeId: 'code-delegated-scaffolding' },
      modelReason: 'Uses model generation for divergent rough options prior to clinical review.',
    },
    {
      id: pI2M2,
      interviewId: i2Id,
      readingId: r2Id,
      source: 'reading',
      span: mustLocate(
        i2Turns,
        4,
        'Walking into a room with ten disposable options instead of two polished mocks lowered everyone’s defensiveness; charge nurses cross things out right on screen because nothing looks precious.',
      ),
      text: 'Walking into a room with ten disposable options instead of two polished mocks lowered everyone’s defensiveness; charge nurses cross things out right on screen because nothing looks precious.',
      code: { proposed: 'Disposable options lower defensiveness' },
      modelReason: 'Describes a social effect in critique sessions not captured by existing scaffolding or disclosure codes.',
    },
    {
      id: pI2M3,
      interviewId: i2Id,
      readingId: r2Id,
      source: 'reading',
      span: mustLocate(
        i2Turns,
        6,
        'A model has never stood at a nurses’ station at 6 AM watching someone read a screen mid-interruption, so safety states stay hand-drawn against observed ward routines.',
      ),
      text: 'A model has never stood at a nurses’ station at 6 AM watching someone read a screen mid-interruption, so safety states stay hand-drawn against observed ward routines.',
      code: { codeId: 'code-refusal-boundary' },
      modelReason: 'Grounds manual boundary in situated clinical observation and patient-safety risk.',
    },
  ];

  // ---- Interview 3: Priya (Senior Features Editor, regional newsroom, 8 years, Daily) ----
  const s3Digest = 'c0a1e57022000000000000000000000000000000000000000000000000000003';
  const i3Id = `session-${s3Digest}`;
  const i3Start = at(-3 * DAY_MS);
  const i3Turns = buildTurns(3, i3Start, execution, [
    {
      role: 'interviewer',
      text: 'What does your editorial work involve week to week, and how long have you worked in journalism?',
    },
    {
      role: 'participant',
      text: 'Eight years in local and regional journalism. Right now I edit long-form civic features and write a weekly housing column at an independent metro newsroom.',
    },
    {
      role: 'interviewer',
      text: 'Tell me about a concrete piece of work from the past two weeks where an AI tool entered your editing or writing routine.',
      covered: ['open-craft'],
      profile: [
        { fieldId: 'role', value: 'Senior Features Editor', status: 'extracted' },
        { fieldId: 'years_in_practice', value: '8 years', status: 'extracted' },
      ],
    },
    {
      role: 'participant',
      text: 'Every morning now I feed four-hour zoning board transcripts and our style sheet into a model to pull timestamped topic indexes and first-pass service roundups. It clears the transcript pile fast, yet spending two hours sanding down flat, bloodless machine sentences leaves me feeling like a line mechanic rather than a writer.',
    },
    {
      role: 'interviewer',
      text: 'Where do you refuse to let the model touch a piece?',
      covered: ['recent-episode'],
      profile: [{ fieldId: 'ai_use_pattern', value: 'Daily', status: 'extracted' }],
    },
    {
      role: 'participant',
      text: 'Never on my housing column and never on quotes or narrative structure in a reported feature. Struggling through a lede is how you find out what your reporting actually proves; if a machine smooths the transition, it hides the hole where a second source should be.',
    },
    {
      role: 'interviewer',
      text: 'How do editors, reporters, and readers in your newsroom talk about that boundary?',
      covered: ['refusal-line'],
    },
    {
      role: 'participant',
      text: 'Honestly, it is awkward. Our publisher celebrates newsletter output numbers at all-hands meetings, while in the newsroom people minimize their browser tab when a colleague walks past. We still have no plain note telling subscribers when a civic roundup started from an automated summary, and that silence sits badly with me.',
    },
    {
      role: 'interviewer',
      text: 'Is there anything else about how these tools sit inside editorial work that you want to add?',
      covered: ['norms-and-disclosure'],
    },
    {
      role: 'participant',
      text: 'I started blocking Friday mornings offline with paper notebooks just to protect unassisted reporting time, because otherwise AI-assisted volume expands to fill every quiet hour.',
    },
    {
      role: 'interviewer',
      text: 'Thank you for sharing those details. We will wrap up here.',
      covered: ['close-anything-else'],
      concludes: true,
    },
  ]);
  const i3End = i3Turns[i3Turns.length - 1].at;
  const r3Id = '01960000-0000-4000-8000-000000000303';
  const pI3M1 = '01960000-0000-4000-8000-000000000509';
  const pI3M2 = '01960000-0000-4000-8000-00000000050a';
  const pI3M3 = '01960000-0000-4000-8000-00000000050b';
  const pI3P1 = '01960000-0000-4000-8000-00000000050c';
  const r3Passages: ModelPassage[] = [
    {
      id: pI3M1,
      interviewId: i3Id,
      readingId: r3Id,
      source: 'reading',
      span: mustLocate(
        i3Turns,
        4,
        'Every morning now I feed four-hour zoning board transcripts and our style sheet into a model to pull timestamped topic indexes and first-pass service roundups.',
      ),
      text: 'Every morning now I feed four-hour zoning board transcripts and our style sheet into a model to pull timestamped topic indexes and first-pass service roundups.',
      code: { codeId: 'code-delegated-scaffolding' },
      modelReason: 'Delegates transcript indexing and routine service roundups.',
    },
    {
      id: pI3M2,
      interviewId: i3Id,
      readingId: r3Id,
      source: 'reading',
      span: mustLocate(
        i3Turns,
        4,
        'spending two hours sanding down flat, bloodless machine sentences leaves me feeling like a line mechanic rather than a writer.',
      ),
      text: 'spending two hours sanding down flat, bloodless machine sentences leaves me feeling like a line mechanic rather than a writer.',
      code: { codeId: 'code-skill-erosion' },
      modelReason: 'Captures loss of authorship when editing generated drafts.',
    },
    {
      id: pI3M3,
      interviewId: i3Id,
      readingId: r3Id,
      source: 'reading',
      span: mustLocate(
        i3Turns,
        10,
        'I started blocking Friday mornings offline with paper notebooks just to protect unassisted reporting time, because otherwise AI-assisted volume expands to fill every quiet hour.',
      ),
      text: 'I started blocking Friday mornings offline with paper notebooks just to protect unassisted reporting time, because otherwise AI-assisted volume expands to fill every quiet hour.',
      code: { proposed: 'Protected offline craft time' },
      modelReason: 'Deliberate calendar boundary to preserve manual reporting practice.',
    },
  ];
  const i3HumanPassages: PersonPassage[] = [
    {
      id: pI3P1,
      interviewId: i3Id,
      source: 'person',
      by: authorId,
      span: mustLocate(
        i3Turns,
        8,
        'Our publisher celebrates newsletter output numbers at all-hands meetings, while in the newsroom people minimize their browser tab when a colleague walks past.',
      ),
      text: 'Our publisher celebrates newsletter output numbers at all-hands meetings, while in the newsroom people minimize their browser tab when a colleague walks past.',
      code: { codeId: 'code-unspoken-norm' },
    },
  ];

  // ---- Interview 4: Tomas (Structural Timber Engineer, 17 years — DEVIANT / NUANCE CASE, finished) ----
  const s4Digest = 'c0a1e57022000000000000000000000000000000000000000000000000000004';
  const i4Id = `session-${s4Digest}`;
  const i4Start = at(-2 * DAY_MS);
  const i4Turns = buildTurns(4, i4Start, execution, [
    {
      role: 'interviewer',
      text: 'To start, what does your engineering practice involve, and how long have you worked in the field?',
    },
    {
      role: 'participant',
      text: 'Seventeen years in structural engineering, the last eight as a partner at a twelve-person mass-timber and retrofit studio. I stamp structural calculations and write the design basis letters that contractors and city plan checkers rely on.',
    },
    {
      role: 'interviewer',
      text: 'Have AI tools entered your recent project work, or have you tried them and decided against using them?',
      covered: ['open-craft'],
      profile: [
        { fieldId: 'role', value: 'Structural Timber Engineer', status: 'extracted' },
        { fieldId: 'years_in_practice', value: '17 years', status: 'extracted' },
      ],
    },
    {
      role: 'participant',
      text: 'We ran a one-month trial in January and I stopped using them for any drafting at all. People say you can let a model write the rough calculation narrative and apply engineering judgment afterward, and in my experience that is backwards: writing the rough narrative from a blank sheet is the exact moment you notice a load path does not close.',
    },
    {
      role: 'interviewer',
      text: 'Can you point to a specific memo or calculation during that trial that convinced you rough drafting could not be separated from checking?',
      covered: ['recent-episode'],
      profile: [{ fieldId: 'ai_use_pattern', value: 'Stopped after trying', status: 'extracted' }],
    },
    {
      role: 'participant',
      text: 'A junior engineer brought me an AI-drafted timber-to-steel connection note for a school gymnasium roof. Because every paragraph read like a finished textbook, neither of us felt the friction you normally get when an assumption is shaky, until my hand check caught an unverified shear-plate eccentricity buried in smooth prose.',
    },
    {
      role: 'interviewer',
      text: 'How did your studio handle norms and client communication once you ended that trial?',
      covered: ['refusal-line'],
    },
    {
      role: 'participant',
      text: 'Instead of leaving people to guess or hide tools, we put a one-paragraph studio rule in our client agreements: staff may use search tools to locate code clauses or format CSV schedules, and nobody puts generated prose into an engineering note. Having it written down in plain sight removed all weirdness — nobody hides a screen, and I have to jump to a site call now so I will finish here.',
    },
  ]);
  const i4End = i4Turns[i4Turns.length - 1].at + MINUTE_MS;
  const r4Id = '01960000-0000-4000-8000-000000000304';
  const pI4M1 = '01960000-0000-4000-8000-00000000050d';
  const pI4M2 = '01960000-0000-4000-8000-00000000050e';
  const pI4P1 = '01960000-0000-4000-8000-00000000050f';
  const r4Passages: ModelPassage[] = [
    {
      id: pI4M1,
      interviewId: i4Id,
      readingId: r4Id,
      source: 'reading',
      span: mustLocate(
        i4Turns,
        4,
        'People say you can let a model write the rough calculation narrative and apply engineering judgment afterward, and in my experience that is backwards: writing the rough narrative from a blank sheet is the exact moment you notice a load path does not close.',
      ),
      text: 'People say you can let a model write the rough calculation narrative and apply engineering judgment afterward, and in my experience that is backwards: writing the rough narrative from a blank sheet is the exact moment you notice a load path does not close.',
      code: { codeId: 'code-refusal-boundary' },
      modelReason: 'Challenges the delegation-then-review model by arguing manual first-drafting is itself the error-detection mechanism.',
    },
    {
      id: pI4M2,
      interviewId: i4Id,
      readingId: r4Id,
      source: 'reading',
      span: mustLocate(
        i4Turns,
        6,
        'Because every paragraph read like a finished textbook, neither of us felt the friction you normally get when an assumption is shaky, until my hand check caught an unverified shear-plate eccentricity buried in smooth prose.',
      ),
      text: 'Because every paragraph read like a finished textbook, neither of us felt the friction you normally get when an assumption is shaky, until my hand check caught an unverified shear-plate eccentricity buried in smooth prose.',
      code: { proposed: 'Polished prose masks shaky assumptions' },
      modelReason: 'Identifies fluency of generated text as a cognitive hazard during technical review.',
    },
  ];
  const i4HumanPassages: PersonPassage[] = [
    {
      id: pI4P1,
      interviewId: i4Id,
      source: 'person',
      by: authorId,
      span: mustLocate(
        i4Turns,
        8,
        'we put a one-paragraph studio rule in our client agreements: staff may use search tools to locate code clauses or format CSV schedules, and nobody puts generated prose into an engineering note.',
      ),
      text: 'we put a one-paragraph studio rule in our client agreements: staff may use search tools to locate code clauses or format CSV schedules, and nobody puts generated prose into an engineering note.',
      code: { codeId: 'code-refusal-boundary' },
    },
  ];

  const interviews: SampleSeededInterview[] = [
    {
      id: i1Id,
      number: 1,
      session: {
        idDigest: s1Digest,
        studyId: SAMPLE_STUDY_ID,
        linkId: SAMPLE_LINK_ID,
        revision: 1,
        language: 'en',
        acceptedAt: i1Start - MINUTE_MS,
        lastTurnAt: i1End,
        endsBy: i1Start + 7 * DAY_MS,
        ended: { at: i1End, how: 'concluded' },
      },
      turns: i1Turns,
      readingRun: {
        id: '01960000-0000-4000-8000-000000000101',
        claimNonce: '01960000-0000-4000-8000-000000000701',
        allocatedAt: i1End + MINUTE_MS,
        completedAt: i1End + 2 * MINUTE_MS,
        execution,
      },
      reading: {
        id: r1Id,
        summary:
          'Elena uses language models daily to cluster merchant support tickets and scaffold spec outlines while keeping financial commitments and customer incident notices strictly manual after a near-miss fee waiver promise. She notes stiffer blank-page writing and paces spec handoffs so engineers do not feel pressured.',
        passages: r1Passages,
      },
      humanPassages: i1HumanPassages,
    },
    {
      id: i2Id,
      number: 2,
      session: {
        idDigest: s2Digest,
        studyId: SAMPLE_STUDY_ID,
        linkId: SAMPLE_LINK_ID,
        revision: 1,
        language: 'en',
        acceptedAt: i2Start - MINUTE_MS,
        lastTurnAt: i2End,
        endsBy: i2Start + 7 * DAY_MS,
        ended: { at: i2End, how: 'concluded' },
      },
      turns: i2Turns,
      readingRun: {
        id: '01960000-0000-4000-8000-000000000102',
        claimNonce: '01960000-0000-4000-8000-000000000702',
        allocatedAt: i2End + MINUTE_MS,
        completedAt: i2End + 2 * MINUTE_MS,
        execution,
      },
      reading: {
        id: r2Id,
        summary:
          'Marcus generates disposable microcopy and table-density variations before hospital workshops so clinical staff critique layouts without preciousness, while keeping ward handoff and safety-state design manual based on observed nurses’ station routines.',
        passages: r2Passages,
      },
      humanPassages: [],
    },
    {
      id: i3Id,
      number: 3,
      session: {
        idDigest: s3Digest,
        studyId: SAMPLE_STUDY_ID,
        linkId: SAMPLE_LINK_ID,
        revision: 1,
        language: 'en',
        acceptedAt: i3Start - MINUTE_MS,
        lastTurnAt: i3End,
        endsBy: i3Start + 7 * DAY_MS,
        ended: { at: i3End, how: 'concluded' },
      },
      turns: i3Turns,
      readingRun: {
        id: '01960000-0000-4000-8000-000000000103',
        claimNonce: '01960000-0000-4000-8000-000000000703',
        allocatedAt: i3End + MINUTE_MS,
        completedAt: i3End + 2 * MINUTE_MS,
        execution,
      },
      reading: {
        id: r3Id,
        summary:
          'Priya uses models daily to index municipal transcripts and draft routine roundups, describing weakened editorial ownership when repairing machine sentences and an unspoken newsroom stigma despite publisher output mandates. She keeps columns and feature ledes manual and blocks offline Friday mornings.',
        passages: r3Passages,
      },
      humanPassages: i3HumanPassages,
    },
    {
      id: i4Id,
      number: 4,
      session: {
        idDigest: s4Digest,
        studyId: SAMPLE_STUDY_ID,
        linkId: SAMPLE_LINK_ID,
        revision: 1,
        language: 'en',
        acceptedAt: i4Start - MINUTE_MS,
        lastTurnAt: i4Turns[i4Turns.length - 1].at,
        endsBy: i4Start + 7 * DAY_MS,
        ended: { at: i4End, how: 'finished' },
      },
      turns: i4Turns,
      readingRun: {
        id: '01960000-0000-4000-8000-000000000104',
        claimNonce: '01960000-0000-4000-8000-000000000704',
        allocatedAt: i4End + MINUTE_MS,
        completedAt: i4End + 2 * MINUTE_MS,
        execution,
      },
      reading: {
        id: r4Id,
        summary:
          'Tomas ended his engineering studio’s one-month AI drafting trial after polished generated prose masked an unverified shear-plate eccentricity in a roof connection note. His studio codified a plain client-facing rule permitting code lookup and CSV formatting while forbidding generated engineering prose.',
        passages: r4Passages,
      },
      humanPassages: i4HumanPassages,
    },
  ];

  const crossCaseId = '01960000-0000-4000-8000-000000000401';
  const crossCaseRunId = '01960000-0000-4000-8000-000000000201';
  const decisionAt = at(-36 * 60 * MINUTE_MS);

  const passageDecisions: ResearcherDecision[] = [
    // Exclude noisy role-intro model passage on Interview 1 so comparisons stay focused on episodes.
    {
      version: 1,
      by: authorId,
      at: decisionAt,
      target: { kind: 'passage', passageId: pI1M3 },
      change: { kind: 'exclude' },
    },
    // Map Priya's proposed offline-time passage onto the study's Refusal boundary code.
    {
      version: 1,
      by: authorId,
      at: decisionAt + MINUTE_MS,
      target: { kind: 'passage', passageId: pI3M3 },
      change: { kind: 'set-code', code: { codeId: 'code-refusal-boundary' } },
    },
  ];

  const sources = interviews.map((interview) => ({
    interviewId: interview.id,
    passages: effectivePassages(interview.reading.passages, interview.humanPassages, passageDecisions),
  }));

  const crossCaseCompletedAt = at(-24 * 60 * MINUTE_MS);
  const crossCaseReading: CrossCaseReading = {
    id: crossCaseId,
    studyId: SAMPLE_STUDY_ID,
    runId: crossCaseRunId,
    patterns: [
      {
        id: 'pat-scaffolding-vs-thinking',
        heading: 'Delegating first-pass scaffolding works only where rough drafting is separable from error detection',
        centralIdea:
          'Practitioners in product, design, and journalism use models to clear high-volume sorting or generate disposable options before applying judgment, whereas structural engineering rejected rough-draft delegation because composing from a blank page is how hidden load-path assumptions get caught.',
        supporting: [pI1M1, pI2M1, pI3M1],
        challenging: [pI4M1, pI4M2],
      },
      {
        id: 'pat-harm-anchored-refusal',
        heading: 'Direct accountability for financial, clinical, editorial, or structural harm anchors non-negotiable manual boundaries',
        centralIdea:
          'Across all four cases, practitioners draw explicit manual lines around outputs where fluent prose could conceal consequential error: customer fee commitments, inpatient handoff badges, investigative ledes, and stamped structural connection notes.',
        supporting: [
          pI1M2,
          pI2M3,
          pI3M3,
          pI4P1,
        ],
        challenging: [],
      },
      {
        id: 'pat-norms-and-secrecy',
        heading: 'Unstated disclosure rules turn everyday AI use into quiet work unless organizations write an explicit external norm',
        centralIdea:
          'Where leadership rewards AI-accelerated throughput without defining what peers or audiences are told, practitioners throttle handoffs or hide browser tabs; writing a plain rule into client agreements eliminated secrecy.',
        supporting: [pI1P2, pI3P1],
        challenging: [pI4P1],
      },
    ],
    divergences: [
      {
        topic: 'Whether first-pass drafting can be delegated without weakening judgment',
        positions: [
          {
            description:
              'Delegating ticket clustering, workshop variants, or transcript indexing frees capacity for higher-stakes judgment and stakeholder critique.',
            passages: [pI1M1, pI2M1, pI2M2],
          },
          {
            description:
              'Skipping manual rough drafting removes the cognitive friction needed to spot flawed assumptions, and editing flat machine prose erodes craft fluency.',
            passages: [pI4M1, pI4M2, pI1P1, pI3M2],
          },
        ],
      },
      {
        topic: 'Workplace transparency around AI assistance',
        positions: [
          {
            description:
              'Output pressure without external disclosure standards produces hidden tabs and delayed handoffs.',
            passages: [pI3P1, pI1P2],
          },
          {
            description:
              'A short, explicit client-agreement clause specifying permitted and forbidden uses removes stigma.',
            passages: [pI4P1],
          },
        ],
      },
    ],
    limitations: [
      'Four purposively sampled senior practitioners (8 to 17 years in practice); junior practitioners without pre-AI craft habits are not yet represented.',
      'Accounts rely on self-reported recent episodes rather than direct observation of work artifacts before and after editing.',
    ],
  };

  const patternDecision: ResearcherDecision = {
    version: 1,
    by: authorId,
    at: crossCaseCompletedAt + 5 * MINUTE_MS,
    target: { kind: 'pattern', crossCaseId, patternId: 'pat-scaffolding-vs-thinking' },
    change: { kind: 'accept' },
  };

  const memoAt = crossCaseCompletedAt + 10 * MINUTE_MS;
  const memos: Memo[] = [
    {
      id: '01960000-0000-4000-8000-000000000601',
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'study' },
      by: authorId,
      at: memoAt,
      editedAt: null,
      text: 'Sampled four experienced practitioners across distinct accountability regimes. Interview 4 (Tomas, structural timber) broke our initial assumption that everyone converges on "AI drafts, human edits" — keep recruiting high-liability roles in wave 2.',
    },
    {
      id: '01960000-0000-4000-8000-000000000602',
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'interview', interviewId: i4Id },
      by: authorId,
      at: memoAt + MINUTE_MS,
      editedAt: null,
      text: 'Participant chose Finish at 8 turns for a site call, after giving the clearest deviant case in the set: rough writing as load-path verification rather than mere communication.',
    },
    {
      id: '01960000-0000-4000-8000-000000000603',
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'passage', passageId: pI3P1 },
      by: authorId,
      at: memoAt + 2 * MINUTE_MS,
      editedAt: null,
      text: 'Compare "minimizing browser tabs" here with Elena holding back specs overnight in Interview 1: both manage social friction caused by unacknowledged speed expectations.',
    },
    {
      id: '01960000-0000-4000-8000-000000000604',
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'code', codeId: 'code-refusal-boundary' },
      by: authorId,
      at: memoAt + 3 * MINUTE_MS,
      editedAt: null,
      text: 'Notice how refusal boundaries originate in concrete near-misses (Elena’s wire-reversal fee clause, Marcus’s collapsed pharmacy badge, Tomas’s shear-plate note) rather than abstract ethics statements.',
    },
    {
      id: '01960000-0000-4000-8000-000000000605',
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'pattern', crossCaseId, patternId: 'pat-scaffolding-vs-thinking' },
      by: authorId,
      at: memoAt + 4 * MINUTE_MS,
      editedAt: null,
      text: 'Good candidate for a follow-up study comparing practitioners with <3 years vs >10 years of pre-AI writing experience.',
    },
  ];

  return {
    studyId: SAMPLE_STUDY_ID,
    createdAt: studyCreatedAt,
    updatedAt: studyUpdatedAt,
    protocol,
    link: {
      id: SAMPLE_LINK_ID,
      label: SAMPLE_LINK_LABEL,
      createdAt: studyCreatedAt + MINUTE_MS,
    },
    interviews,
    decisions: [...passageDecisions, patternDecision],
    crossCase: {
      runId: crossCaseRunId,
      claimNonce: '01960000-0000-4000-8000-000000000705',
      allocatedAt: crossCaseCompletedAt - MINUTE_MS,
      completedAt: crossCaseCompletedAt,
      execution,
      sources,
      reading: crossCaseReading,
    },
    memos,
  };
}
