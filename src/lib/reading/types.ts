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

/**
 * A cited stretch of one interview. The interview page, the reader, comparison
 * inputs, counts and the export read it. A model's passage belongs to its
 * reading; a person's passage belongs to the interview alone, always has a
 * place in the transcript, and carries only a codebook code (a new label is
 * added to the codebook first).
 */
export type Passage = {
  id: string;
  interviewId: string;
  /** The words at `span`; the model's quote as given when a model passage's span is null. Exported. */
  text: string;
} & (
  | {
    source: 'reading';
    readingId: string;
    /** Null when the quote is not found unambiguously in a participant turn; shown as "Not found in the transcript". */
    span: Span | null;
    code: PassageCode | null;
    /** The model's own sentence on why it chose the passage. */
    modelReason: string;
  }
  | {
    source: 'person';
    /** The person id of whoever marked it; the reader shows "added by". */
    by: string;
    span: Span;
    code: { codeId: string } | null;
  }
);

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

/** What a researcher's decision is about: a passage, or one pattern of a reading across interviews. */
export type DecisionTarget =
  | { kind: 'passage'; passageId: string }
  | { kind: 'pattern'; crossCaseId: string; patternId: string };

/** A decision on a passage excludes it or sets its code; it never changes its words. */
export type PassageChange =
  | { kind: 'exclude' }
  | { kind: 'set-code'; code: { codeId: string } | null };

/** A decision on a pattern rewords its statement, excludes it, or accepts it. Silence is not acceptance. */
export type PatternChange =
  | { kind: 'edit'; text: string }
  | { kind: 'exclude' }
  | { kind: 'accept' };

export type Change = PassageChange | PatternChange;

/**
 * The current state of the researcher's decision on one target. The reader
 * and the counts "after your corrections" read it. A null change is a
 * decision withdrawn.
 */
export type ResearcherDecision = {
  /** Compare-and-set between tabs and between people. */
  version: number;
  /** The person id of whoever last changed it; shown beside the correction. */
  by: string;
  at: number;
} & (
  | { target: Extract<DecisionTarget, { kind: 'passage' }>; change: PassageChange | null }
  | { target: Extract<DecisionTarget, { kind: 'pattern' }>; change: PatternChange | null }
);

/** What a memo is attached to, within its study. */
export type MemoTarget =
  | { kind: 'study' }
  | { kind: 'interview'; interviewId: string }
  | { kind: 'passage'; passageId: string }
  | { kind: 'code'; codeId: string }
  | { kind: 'pattern'; crossCaseId: string; patternId: string };

/** A memo's length bound, in UTF-16 code units. */
export const MAX_MEMO_CHARS = 4_000;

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
  /** Plain text, 1 to MAX_MEMO_CHARS. */
  text: string;
}

/**
 * The one string form of a target, for a table key or a map key. Nothing else
 * builds or parses it; two targets have the same key exactly when they are
 * the same target.
 */
export function targetKey(target: MemoTarget | DecisionTarget): string {
  switch (target.kind) {
    case 'study': return JSON.stringify(['study']);
    case 'interview': return JSON.stringify(['interview', target.interviewId]);
    case 'passage': return JSON.stringify(['passage', target.passageId]);
    case 'code': return JSON.stringify(['code', target.codeId]);
    case 'pattern': return JSON.stringify(['pattern', target.crossCaseId, target.patternId]);
  }
}

export const MIN_COMPARISON_GROUPS = 2;
export const MAX_COMPARISON_GROUPS = 8;
export const MAX_COMPARISON_GROUP_ID_CHARS = 64;
export const MAX_COMPARISON_GROUP_LABEL_CHARS = 120;

export interface ComparisonGroup {
  id: string;
  label: string;
  interviewIds: string[];
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function hasInvalidGroupText(value: string): boolean {
  return CONTROL_CHAR_RE.test(value) || LONE_SURROGATE_RE.test(value);
}

/**
 * Validates and normalizes comparison groups into disjoint, non-empty groups
 * with trimmed unique ids and labels. Returns `null` if invalid.
 */
export function normalizeComparisonGroups(
  value: unknown,
  selectedInterviewIds?: readonly string[],
): ComparisonGroup[] | null {
  if (!Array.isArray(value) || value.length < MIN_COMPARISON_GROUPS || value.length > MAX_COMPARISON_GROUPS) {
    return null;
  }

  const seenGroupIds = new Set<string>();
  const seenGroupLabels = new Set<string>();
  const seenInterviewIds = new Set<string>();
  const normalized: ComparisonGroup[] = [];

  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const candidate = entry as Record<string, unknown>;

    if (typeof candidate.id !== 'string' || hasInvalidGroupText(candidate.id)) return null;
    const id = candidate.id.trim();
    if (id.length === 0 || id.length > MAX_COMPARISON_GROUP_ID_CHARS || seenGroupIds.has(id)) return null;
    seenGroupIds.add(id);

    if (typeof candidate.label !== 'string' || hasInvalidGroupText(candidate.label)) return null;
    const label = candidate.label.trim();
    if (label.length === 0 || label.length > MAX_COMPARISON_GROUP_LABEL_CHARS || seenGroupLabels.has(label)) return null;
    seenGroupLabels.add(label);

    if (!Array.isArray(candidate.interviewIds) || candidate.interviewIds.length === 0) return null;
    const interviewIds: string[] = [];
    for (const rawId of candidate.interviewIds) {
      if (typeof rawId !== 'string' || rawId.length === 0 || rawId.length > 200) return null;
      if (seenInterviewIds.has(rawId)) return null;
      seenInterviewIds.add(rawId);
      interviewIds.push(rawId);
    }

    normalized.push({ id, label, interviewIds });
  }

  if (selectedInterviewIds !== undefined) {
    const selected = new Set(selectedInterviewIds);
    if (selected.size !== selectedInterviewIds.length || seenInterviewIds.size !== selected.size) {
      return null;
    }
    for (const interviewId of seenInterviewIds) {
      if (!selected.has(interviewId)) return null;
    }
  }

  return normalized;
}
