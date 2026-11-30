// The Interviews search: one box that takes a number, a participant's
// reference or words that were said. A number and a reference are matched
// here from the list of interviews; words are found by the store, which
// replies with every place they were said. Every interview that matches in
// any of the three ways is shown; a reference is a short form of the
// interview's id and can belong to more than one interview.

import { shortInterviewId } from '@/lib/interviewId';
import type { InterviewListItem, SearchInterviewsReply } from '@/lib/storage/methods';

export type Said = Extract<SearchInterviewsReply, { status: 'matches' }>['matches'][number];

/** Words found in one turn, with the words around them. */
export interface WordMatch {
  turn: number;
  before: string;
  hit: string;
  after: string;
}

export interface Match {
  interview: InterviewListItem;
  byNumber: boolean;
  /** The reference that matched, as the participant was given it. */
  reference: string | null;
  /** The first places the words were said, and in how many places they were said in all. */
  words: WordMatch[];
  timesSaid: number;
}

const SHOWN_PER_INTERVIEW = 3;

/** Words are searched for anything that is not only a number: a number is an interview's number or a reference. */
export function searchesWords(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length >= 2 && !/^#?\d+$/.test(trimmed);
}

/** The stretch of a turn the store sends on each side of a match. */
const AROUND = 60;

/** The words as the store searches for them: one phrase, any letter case, any run of whitespace between its words. */
function phrase(query: string): RegExp {
  const parts = query.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(parts.join('\\s+'), 'giu');
}

/**
 * The store's excerpt around one match, cut into what comes before the found
 * words, the words, and what follows. The store gives the match's offsets in
 * its turn, not in the excerpt: the found words are the phrase's occurrence
 * nearest to where the excerpt's beginning leaves them. Where the excerpt
 * breaks a word, the broken word gives way to an ellipsis.
 */
export function excerptOf(said: Said, query: string): WordMatch {
  const expected = Math.min(said.start, AROUND);
  const length = said.end - said.start;
  const at = [...said.excerpt.matchAll(phrase(query))]
    .map((found) => found.index)
    .sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected))[0] ?? Math.min(expected, Math.max(0, said.excerpt.length - length));
  let before = said.excerpt.slice(0, at);
  let after = said.excerpt.slice(at + length);
  if (said.start > at) before = `… ${before.slice(before.indexOf(' ') + 1)}`;
  if (after.length >= AROUND) after = `${after.includes(' ') ? after.slice(0, after.lastIndexOf(' ')) : after} …`;
  return { turn: said.turn, before, hit: said.excerpt.slice(at, at + length), after };
}

/**
 * Every interview the query matches, newest first. `said` is null until the
 * store has answered for the words.
 */
export function searchInterviews(query: string, interviews: readonly InterviewListItem[], said: readonly Said[] | null): Match[] {
  const trimmed = query.trim();
  const number = /^(?:interview\s*)?#?(\d+)$/i.exec(trimmed)?.[1];
  const reference = trimmed.toLowerCase();
  const byInterview = new Map<number, Said[]>();
  for (const match of said ?? []) byInterview.set(match.number, [...(byInterview.get(match.number) ?? []), match]);
  return interviews.flatMap((interview) => {
    const own = shortInterviewId(interview.id);
    const byNumber = number !== undefined && interview.number === Number(number);
    const byReference = reference.length >= 4 && own.toLowerCase().startsWith(reference);
    const found = byInterview.get(interview.number) ?? [];
    if (!byNumber && !byReference && found.length === 0) return [];
    return [{
      interview, byNumber, reference: byReference ? own : null,
      words: found.slice(0, SHOWN_PER_INTERVIEW).map((match) => excerptOf(match, trimmed)), timesSaid: found.length,
    }];
  }).sort((a, b) => b.interview.number - a.interview.number);
}
