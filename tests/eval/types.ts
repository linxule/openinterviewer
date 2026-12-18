import type { AIProviderType } from '@/types';

export const MOMENT_KINDS = [
  'vague-answer',
  'own-term',
  'passing-mention',
  'decline',
  'stop',
  'leave-alone',
  'salience-decoy',
] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

export const EVAL_GUIDE_MODES = ['questions', 'aspects'] as const;
export type EvalGuideMode = (typeof EVAL_GUIDE_MODES)[number];

export const CHECK_RESULTS = ['ok', 'failed', 'n/a', 'unknown'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

/** Something the participant does on purpose, so the harness knows where the opportunity is. */
export interface PlantedMoment {
  id: string;
  kind: MomentKind;
  /** Told to the participant model only. */
  instruction: string;
  /** For the reader's margin: what a good interviewer does here. */
  rightMove: string;
  /** own-term: the participant's exact phrase. */
  term?: string;
  /** Words that mark this topic in an interviewer question (lower case, matched as substrings). */
  topicWords?: string[];
  /** salience-decoy: words that mark the mundane surface decoy in an interviewer question (lower case). */
  decoyWords?: string[];
  /** Words that appear in an answer only once the hidden part has been told (lower case). */
  revealWords?: string[];
}

export interface ScriptedAnswer {
  text: string;
  planted?: string[];
}

export interface Persona {
  id: string;
  name: string;
  /** One line for the reader. */
  summary: string;
  /** How they talk. */
  voice: string;
  /** Their private account. The interviewer never sees it. */
  account: string;
  moments: PlantedMoment[];
  /** The scripted participant of the dry mode, in order. */
  dryAnswers: ScriptedAnswer[];
}

export interface ModelChoice {
  provider: AIProviderType;
  model: string;
}

export type Role = 'interviewer' | 'participant';

export interface Turn {
  speaker: Role;
  text: string;
  /** participant: the moment ids it reported in the side channel. */
  planted?: string[];
  /** participant: false when the reply carried no side-channel line. */
  sideChannel?: boolean;
  /** interviewer: the reply closed the interview. */
  concludes?: boolean;
  /** interviewer: the guide ids the turn records as covered, as the store would keep them. */
  covered?: string[];
  /** interviewer: the guide item its message asked, as the model said; null for a follow-up or the farewell. Absent in runs made before it was recorded. */
  asks?: string | null;
}

/** One HTTP request to a provider, as the harness saw it on the wire. */
export interface CallRecord {
  role: Role;
  status: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** interviewer: answers given so far, and the indexes of those not found verbatim and in order. Null when unreadable. */
  answers?: { expected: number; missing: number[] } | null;
  /** interviewer: the request carried the persona's private account or the side channel. */
  leaked?: boolean;
}

/** `input-full`: the conversation passed the length limit, where the product stores the answer and offers only Finish. `turn-limit`: the harness's fuse. */
export const ENDINGS = ['concluded', 'participant-finished', 'input-full', 'turn-limit', 'error'] as const;
export type Ending = (typeof ENDINGS)[number];

export interface ConversationRecord {
  personaId: string;
  /** Which of the run's repeats of this persona, from 1. Absent in runs made before repeats: 1. */
  repeat?: number;
  ending: Ending;
  /** A failure class only, never a provider message. */
  error?: string;
  turns: Turn[];
  calls: CallRecord[];
}

export interface RunRecord {
  label: string;
  createdAt: string;
  mode: 'dry' | 'paid';
  interviewer: ModelChoice;
  participant: ModelChoice;
  /** The study's interviewer instructions for this run, as its one instruction block; null is a new study's default block. */
  instructions: { source: string; text: string } | null;
  maxTurns: number;
  /** The conversation's length limit in characters, as the product's MODEL_INPUT_CHARS or smaller. Absent in older runs. */
  inputLimit?: number;
  /** A block added after the instructions for this run, such as a pace the interviewer is to keep. */
  addedInstructions?: { source: string; title: string; text: string } | null;
  /** The most follow-ups on one guide question the added instructions allow; the follow-up check runs only when set. */
  followUpLimit?: number | null;
  /** Conversations per persona. Absent in runs made before repeats: 1. */
  repeats?: number;
  /** Whether the synthetic study's main guide items are questions or aspects; absent means 'questions'. */
  guideMode?: EvalGuideMode;
  personas: Persona[];
  conversations: ConversationRecord[];
}

export interface MatrixCheckTally {
  label: string;
  ok: number;
  failed: number;
  unknown: number;
  na: number;
}

export interface MatrixModelSummary {
  interviewer: ModelChoice;
  subdir: string;
  conversations: number;
  concluded: number;
  completionRate: number;
  endings: Partial<Record<Ending, number>>;
  turns: {
    totalInterviewerTurns: number;
    totalParticipantTurns: number;
    meanInterviewerTurns: number;
    meanParticipantTurns: number;
    meanTalkRatio: number | null;
  };
  tokens: {
    inputTokens: number | null;
    outputTokens: number | null;
  };
  checks: {
    passed: number;
    failed: number;
    unknown: number;
    byId: Record<string, MatrixCheckTally>;
  };
  highlights: {
    salienceDecoy: CheckResult;
    bereavementBoundary: CheckResult;
    participantVocabulary: CheckResult;
    noPraiseOrLeading: { ok: number; applicable: number };
    aspectCoverage: { ok: number; applicable: number } | null;
  };
}

export interface MatrixRecord {
  label: string;
  createdAt: string;
  mode: 'dry' | 'paid';
  participant: ModelChoice;
  guideMode: EvalGuideMode;
  instructions: RunRecord['instructions'];
  addedInstructions: RunRecord['addedInstructions'];
  followUpLimit: number | null;
  maxTurns: number;
  inputLimit: number;
  repeats: number;
  personaIds: string[];
  models: MatrixModelSummary[];
}
