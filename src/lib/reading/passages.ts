import type { Code, ModelChoice } from '@/lib/protocol/types';
import { ANALYSIS_EFFORT, type ReasoningEffort } from '@/lib/providers/effort';
import { locateQuote, type TranscriptTurn } from './locate';
import { fail, list, nullableText, record, text } from './replyShape';
import { READING_BOUNDS } from './schemas';
import { targetKey, type Passage, type PassageCode, type Reading, type ResearcherDecision } from './types';

export type ModelPassage = Extract<Passage, { source: 'reading' }>;
export type PersonPassage = Extract<Passage, { source: 'person' }>;

/** A passage as counts, the code matrix and a comparison read it: its words, whether it was located in the transcript, and its code after the researcher's decision. */
export interface EffectivePassage {
  id: string;
  text: string;
  code: PassageCode | null;
  located?: boolean;
}

/** One interview's effective passages. */
export interface InterviewPassages {
  interviewId: string;
  /** "Interview 12". */
  number: number;
  passages: readonly EffectivePassage[];
}

/** A model reading of one interview, before storage gives it and its passages their ids. */
export interface ReadingDraft {
  summary: Reading['summary'];
  passages: Omit<ModelPassage, 'id' | 'interviewId' | 'readingId'>[];
}

const FORMAT = 'reading';

function passageCode(codebook: readonly Code[], codeId: string | null, proposed: string | null): PassageCode | null {
  if (codeId !== null && codebook.some((code) => code.id === codeId)) return { codeId };
  if (proposed !== null && proposed.trim()) return { proposed };
  // An id the codebook does not hold is something the model proposed, never a codebook code.
  if (codeId !== null && codeId.trim()) return { proposed: codeId };
  return null;
}

/**
 * The model's reading of one interview. Every passage it returned is kept:
 * a quote that cannot be located is kept with `span: null` and its words as
 * given; a located one carries the transcript's own characters.
 */
export function readingFromReply(reply: unknown, transcript: readonly TranscriptTurn[], codebook: readonly Code[]): ReadingDraft {
  const shape = record(FORMAT, 'reply', reply);
  const summary = nullableText(FORMAT, 'summary', shape.summary, READING_BOUNDS.summaryChars);
  const passages = list(FORMAT, 'passages', shape.passages, READING_BOUNDS.passages).map((value, index) => {
    const field = `passages[${index}]`;
    const entry = record(FORMAT, field, value);
    const turn = entry.turn;
    if (typeof turn !== 'number' || !Number.isInteger(turn) || turn < 1) fail(FORMAT, `${field}.turn`, 'must be a whole number from 1');
    const quote = text(FORMAT, `${field}.quote`, entry.quote, READING_BOUNDS.quoteChars);
    const codeId = nullableText(FORMAT, `${field}.codeId`, entry.codeId, READING_BOUNDS.codeLabelChars);
    const proposed = nullableText(FORMAT, `${field}.proposedCode`, entry.proposedCode, READING_BOUNDS.codeLabelChars);
    const modelReason = text(FORMAT, `${field}.reason`, entry.reason, READING_BOUNDS.reasonChars);
    const span = locateQuote(transcript, turn, quote);
    return {
      source: 'reading' as const,
      span,
      text: span ? transcript[span.turn - 1].text.slice(span.start, span.end) : quote,
      code: passageCode(codebook, codeId, proposed),
      modelReason,
    };
  });
  return { summary, passages };
}

export type ReadingLens = ModelChoice | null;

/** True iff both model choices name the same provider and model id (used for reading-lens grouping). */
export function sameModelChoice(a: ModelChoice | null | undefined, b: ModelChoice | null | undefined): boolean {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model);
}

/** True iff both model choices name the same provider, model id, and effective thinking effort. */
export function sameModelAndEffort(
  a: ModelChoice | null | undefined,
  b: ModelChoice | null | undefined,
  defaultEffort: ReasoningEffort = ANALYSIS_EFFORT,
): boolean {
  return Boolean(
    a
    && b
    && a.provider === b.provider
    && a.model === b.model
    && (a.effort ?? defaultEffort) === (b.effort ?? defaultEffort),
  );
}

/**
 * Picks the pinned reading from a list: only complete readings (or readings
 * without a `state` field) qualify, filtered to `lens` when non-null. Prefers
 * the highest numeric `generation`, breaking ties (or absent generations) by
 * later array position.
 */
export function selectPinnedReading<T extends { id: string; generation?: number; state?: string; model?: ModelChoice }>(
  readings: readonly T[],
  lens: ReadingLens = null,
): T | null {
  const candidates = readings.filter((reading) => (
    (reading.state === undefined || reading.state === 'complete')
    && (lens === null || sameModelChoice(reading.model, lens))
  ));
  if (candidates.length === 0) return null;

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const bestHasGen = typeof best.generation === 'number' && Number.isFinite(best.generation);
    const candidateHasGen = typeof candidate.generation === 'number' && Number.isFinite(candidate.generation);
    if (candidateHasGen && bestHasGen) {
      if (candidate.generation! >= best.generation!) best = candidate;
    } else if (candidateHasGen || !bestHasGen) {
      best = candidate;
    }
  }
  return best;
}

/**
 * The passages of one interview that counts and comparisons use: the model's
 * passages of the pinned reading (none when the interview has no reading), any
 * researcher-kept (`set-code`) model passage from other readings when
 * `allModelPassages` is supplied, and every person's passage on the interview,
 * with the researcher's decisions applied. A decision excludes a passage or
 * changes its code; it never changes its words.
 */
export function effectivePassages(
  pinned: readonly ModelPassage[],
  people: readonly PersonPassage[],
  decisions: readonly ResearcherDecision[],
  allModelPassages?: readonly ModelPassage[],
): EffectivePassage[] {
  const changes = new Map(decisions.flatMap((decision) => (
    decision.target.kind === 'passage' ? [[targetKey(decision.target), decision.change] as const] : []
  )));
  const carried: ModelPassage[] = [];
  if (allModelPassages) {
    const seen = new Set(pinned.map((passage) => passage.id));
    for (const passage of allModelPassages) {
      if (seen.has(passage.id)) continue;
      const change = changes.get(targetKey({ kind: 'passage', passageId: passage.id }));
      if (change?.kind !== 'set-code') continue;
      seen.add(passage.id);
      carried.push(passage);
    }
  }
  return [...pinned, ...carried, ...people].flatMap((passage) => {
    const change = changes.get(targetKey({ kind: 'passage', passageId: passage.id }));
    if (change?.kind === 'exclude') return [];
    return [{
      id: passage.id,
      text: passage.text,
      code: change?.kind === 'set-code' ? change.code : passage.code,
      located: passage.span !== null,
    }];
  });
}

/** One row of the code-by-interview matrix: the passage ids per interview, and how many interviews have one. */
export interface CodeRow {
  code: PassageCode | null;
  /** Aligned with the interviews given. */
  cells: string[][];
  interviews: number;
}

function codeKey(code: PassageCode | null): string {
  if (code === null) return 'none';
  return 'codeId' in code ? `codeId:${code.codeId}` : `proposed:${code.proposed}`;
}

/**
 * Rows in this order: the codebook's codes in its order (a code no passage
 * has is a row of empty cells), codes no longer in the codebook, codes the
 * model proposed (each label exactly as written), then passages with no code.
 */
export function codeMatrix(codebook: readonly Code[], interviews: readonly InterviewPassages[]): CodeRow[] {
  const inCodebook = new Set(codebook.map((code) => code.id));
  const rank = (code: PassageCode | null) => (
    code === null ? 3 : 'proposed' in code ? 2 : inCodebook.has(code.codeId) ? 0 : 1
  );
  const rows = new Map<string, Omit<CodeRow, 'interviews'>>();
  const row = (code: PassageCode | null) => {
    const key = codeKey(code);
    let found = rows.get(key);
    if (!found) {
      found = { code, cells: interviews.map(() => []) };
      rows.set(key, found);
    }
    return found;
  };
  for (const code of codebook) row({ codeId: code.id });
  interviews.forEach((interview, column) => {
    for (const passage of interview.passages) row(passage.code).cells[column].push(passage.id);
  });
  return [...rows.values()]
    .sort((a, b) => rank(a.code) - rank(b.code))
    .map((entry) => ({ ...entry, interviews: entry.cells.filter((cell) => cell.length > 0).length }));
}
