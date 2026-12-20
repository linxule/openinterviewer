import type { DemoContrastingReading, DemoInterview, DemoPassage, DemoReading } from './records';
import type { DemoProtocol } from './study';

/** One answer the visitor can give for the participant; a first answer opens a path. */
export interface DemoChoice {
  id: string;
  text: string;
  path?: string;
}

/** Where a first answer leads: the follow-ups it draws out, and what the researcher made of the interview. */
export interface DemoBranch {
  label: string;
  followUp: string;
  secondChoices: readonly DemoChoice[];
  deepProbe: string;
  thirdChoices: readonly DemoChoice[];
  humanCode: string;
  memo: string;
  proposedCode: string;
  modelReason: string;
  theme: string;
  summary: string;
  /** The summary when the last answer is the visitor's own: it rests on the first two answers alone. */
  firstAnswersSummary: string;
  interpretation: string;
  hypothesis: string;
  nuance: string;
  /** A second scripted reading by another model for inter-coder comparison when all answers are scripted. */
  contrastingReading: DemoContrastingReading;
}

/** A bundled sample transcript that the researcher can import in memory as Interview #5. */
export interface DemoSampleImport {
  number: number;
  participant: string;
  sourceFile: string;
  reference: string;
  exchanges: readonly [question: string, answer: string][];
  suggestedPassage: Extract<DemoPassage, { source: 'model' }>;
  primaryReading: DemoReading;
  contrastingReading: DemoContrastingReading;
}

/** One cited participant turn in a pre-written whole-transcript answer. */
export interface DemoTranscriptCitation {
  number: number;
  turn: number;
  note: string;
}

/** A fixed researcher question across whole transcripts, answered with pre-written text and turn citations. */
export interface DemoTranscriptQuestion {
  id: string;
  question: string;
  answer: string;
  seedCitations: readonly DemoTranscriptCitation[];
  visitorCitation?: (interview: DemoInterview) => { turn: number; note: string } | undefined;
  importedCitation?: { turn: number; note: string };
}

/** A pattern across interviews in Analysis, with the turns that support it. */
export interface DemoFinding {
  id: string;
  title: string;
  text: string;
  /** The supporting turn in each seeded interview, by interview number. */
  seedTurns: Partial<Record<number, number>>;
  /** The supporting turn in the visitor's interview, if its answers support the finding. */
  participantTurn: (interview: DemoInterview) => number | undefined;
}

/**
 * Everything one scripted study holds. The demo's engine and places read the
 * study from here, so a second study is a second script and no other change.
 */
export interface DemoScript {
  id: string;
  project: string;
  researcher: string;
  /** When the seeded records were made. */
  date: number;
  /** The fictional participant the visitor answers for, and the interview their answers become. */
  participant: { name: string; number: number; reference: string };
  protocol: DemoProtocol;
  firstChoices: readonly DemoChoice[];
  branches: Readonly<Record<string, DemoBranch>>;
  closingMessage: string;
  interviews: readonly DemoInterview[];
  /** Scripted contrasting readings for seeded interviews, keyed by interview number. */
  seededContrastingReadings: Readonly<Record<number, DemoContrastingReading>>;
  sampleImport: DemoSampleImport;
  findings: readonly DemoFinding[];
  transcriptQuestions: readonly DemoTranscriptQuestion[];
  /** The study's existing participant link, and the address the demo makes new ones under. */
  link: { name: string; slug: string };
  /** The choice ids of the sample interview, one per question. */
  sample: readonly [string, string, string];
}

export const QUESTION_COUNT = 3;
