/**
 * A place in a transcript. `turn` is 1-based over the full transcript,
 * counting every position, including 5.x system messages. `start` and `end`
 * are half-open UTF-16 code-unit offsets into the stored turn text.
 */
export interface Span {
  turn: number;
  start: number;
  end: number;
}

export const PASSAGE_ORIGINS = ['model', 'researcher'] as const;

/** A cited stretch of one interview. The reader, counts, cross-case inputs and the export read it. */
export interface Passage {
  id: string;
  readingId: string;
  /** Null when the model's quote is not found exactly once in the transcript; shown as "Not found in the transcript". */
  span: Span | null;
  /** The text at `span`; the model's quote as given when `span` is null. Exported. */
  text: string;
  /** A codebook id or a label the model proposed; null for none. */
  code: string | null;
  memo: string;
  origin: (typeof PASSAGE_ORIGINS)[number];
}

/** One reading of one interview. The reader and the export read it. */
export interface Reading {
  id: string;
  interviewId: string;
  /** Re-analysis adds one; earlier generations are kept and shown. */
  generation: number;
  /** The run that wrote it: its codebook, focus and model. */
  runId: string;
  /** A description of what was said; never a typology of the person. */
  summary: string | null;
}

/** One reading across interviews. The cross-case reader, counts and the export read it. */
export interface CrossCaseReading {
  id: string;
  studyId: string;
  /** The run that wrote it; its sources are the passages it read. */
  runId: string;
  patterns: {
    id: string;
    heading: string;
    centralIdea: string;
    /** Passage ids. */
    supporting: string[];
    /** Passage ids; may be empty. */
    challenging: string[];
  }[];
  divergences: {
    topic: string;
    positions: {
      description: string;
      /** Passage ids. */
      passages: string[];
    }[];
  }[];
  limitations: string[];
}

/** The researcher's correction to a passage or pattern. Accepting is explicit; silence is not acceptance. */
export type Change =
  | { kind: 'edit'; text: string; code: string | null }
  | { kind: 'exclude' }
  | { kind: 'accept' };

/** The current state of the researcher's decision on one target. The reader and the counts "after your corrections" read it. */
export interface ResearcherDecision {
  /** A passage id, or `${crossCaseId}/${patternId}`. */
  target: string;
  change: Change | null;
  /** Independent of `change`: adding a note never undoes an exclusion. */
  note: string | null;
  /** Compare-and-set between tabs. */
  version: number;
  at: number;
}
