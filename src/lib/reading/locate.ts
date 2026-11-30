import type { Span } from './types';

/**
 * One position of a transcript as stored, in order. A 6.0 `Turn` is one; a
 * 5.x transcript projects onto this with its system positions kept, so turn
 * numbers count every position.
 */
export interface TranscriptTurn {
  role: 'participant' | 'interviewer' | 'system';
  text: string;
}

/** The longest words a search takes, in UTF-16 code units. */
export const MAX_SEARCH_CHARS = 200;

/**
 * The words as one phrase: each word character for character, any run of
 * whitespace between two of them. Null when there are no words. A model's
 * quote is located with it, and a search finds what was said with it.
 */
export function phrasePattern(phrase: string, flags: 'g' | 'giu'): RegExp | null {
  const words = phrase.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), flags);
}

function occurrences(pattern: RegExp, text: string, turn: number): Span[] {
  const found: Span[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    found.push({ turn, start: match.index, end: match.index + match[0].length });
    // Step one code unit, not past the match, so overlapping repeats count.
    pattern.lastIndex = match.index + 1;
  }
  return found;
}

/**
 * Where a model's quote is in the participant's own words. The quote matches
 * character for character, except that a run of whitespace matches any run of
 * whitespace. It is placed only where it is unambiguous: the one occurrence
 * among all participant turns, or else the one occurrence in the turn the
 * model named. Text in interviewer or system turns is never a passage. Null
 * means unlocated; the caller keeps the passage with the model's quote.
 */
export function locateQuote(transcript: readonly TranscriptTurn[], turn: number, quote: string): Span | null {
  const pattern = phrasePattern(quote, 'g');
  if (!pattern) return null;
  const found = transcript.flatMap((entry, index) => (
    entry.role === 'participant' ? occurrences(pattern, entry.text, index + 1) : []
  ));
  if (found.length === 1) return found[0];
  const inNamedTurn = found.filter((span) => span.turn === turn);
  return inNamedTurn.length === 1 ? inNamedTurn[0] : null;
}
