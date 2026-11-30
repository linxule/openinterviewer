import type { Code } from '@/lib/protocol/types';
import { locateQuote, type TranscriptTurn } from './locate';
import { fail, list, nullableText, record, text } from './replyShape';
import { READING_BOUNDS } from './schemas';
import type { PassageCode, Reading, ResearcherDecision, Span } from './types';

// The stored passage's two forms. When `Passage` in ./types becomes this
// union, these become `Extract<Passage, { source: 'reading' | 'person' }>`.
interface StoredPassage {
  id: string;
  interviewId: string;
  /** The words at `span`; the model's quote as given when a model passage's span is null. */
  text: string;
}
export interface ModelPassage extends StoredPassage {
  source: 'reading';
  readingId: string;
  span: Span | null;
  code: PassageCode | null;
  modelReason: string;
}
export interface PersonPassage extends StoredPassage {
  source: 'person';
  by: string;
  span: Span;
  code: { codeId: string } | null;
}

/** A passage as counts, the code matrix and a comparison read it: its words, and its code after the researcher's decision. */
export interface EffectivePassage {
  id: string;
  text: string;
  code: PassageCode | null;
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

/**
 * The passages of one interview that counts and comparisons use: the model's
 * passages of the pinned reading (none when the interview has no reading) and
 * every person's passage on the interview, with the researcher's decisions
 * applied. A decision excludes a passage or changes its code; it never changes
 * its words.
 */
export function effectivePassages(
  pinned: readonly ModelPassage[],
  people: readonly PersonPassage[],
  decisions: readonly ResearcherDecision[],
): EffectivePassage[] {
  const changes = new Map(decisions.map((decision) => [decision.target, decision.change]));
  return [...pinned, ...people].flatMap((passage) => {
    const change = changes.get(passage.id);
    if (change?.kind === 'exclude') return [];
    return [{ id: passage.id, text: passage.text, code: change?.kind === 'edit' ? change.code : passage.code }];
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
