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

/** A code from the study's codebook, or a label the model proposed that the codebook does not hold. */
export type PassageCode = { codeId: string } | { proposed: string };

/** A cited stretch of one interview. The reader, counts, cross-case inputs and the export read it. */
export interface Passage {
  id: string;
  readingId: string;
  /** Null when the model's quote is not found exactly once in the transcript; shown as "Not found in the transcript". */
  span: Span | null;
  /** The text at `span`; the model's quote as given when `span` is null. Exported. */
  text: string;
  code: PassageCode | null;
  /** The model's own sentence on why it chose the passage; empty for a passage a person added. */
  modelReason: string;
  /** The model, or the person (a person id) who marked it; the reader shows "added by". */
  origin: 'model' | { by: string };
}

/** One reading of one interview. The reader and the export read it. */
export interface Reading {
  id: string;
  interviewId: string;
  /** The run that wrote it: its generation, codebook, focus and model. */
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
  | { kind: 'edit'; text: string; code: PassageCode | null }
  | { kind: 'exclude' }
  | { kind: 'accept' };

/** The current state of the researcher's decision on one target. The reader and the counts "after your corrections" read it. */
export interface ResearcherDecision {
  /** A passage id, or `${crossCaseId}/${patternId}`. */
  target: string;
  change: Change | null;
  /** Compare-and-set between tabs and between people. */
  version: number;
  /** The person id of whoever last changed it; shown beside the correction. */
  by: string;
  at: number;
}

/** What a memo is attached to, within its study. */
export type MemoTarget =
  | { kind: 'study' }
  | { kind: 'interview'; interviewId: string }
  | { kind: 'passage'; passageId: string }
  | { kind: 'code'; codeId: string }
  | { kind: 'pattern'; crossCaseId: string; patternId: string };

/**
 * A person's note. The study overview, the interview page, the passage margin
 * and the code page list memos; the export carries them with names. Only the
 * author edits one.
 */
export interface Memo {
  id: string;
  /** Authorization finds the project through it. */
  studyId: string;
  target: MemoTarget;
  /** The author's person id; shown as their current name. */
  by: string;
  at: number;
  editedAt: number | null;
  /** Plain text. */
  text: string;
}
