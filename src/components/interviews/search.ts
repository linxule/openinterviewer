// The Interviews search: one box that takes a number, a participant's
// reference or words that were said. A number and a reference are matched
// here from the list of interviews; words are found by the store, which
// replies with every place they were said and the words around each. Every
// interview that matches in any of the three ways is shown; a reference is a
// short form of the interview's id and can belong to more than one interview.

import { shortInterviewId } from '@/lib/interviewId';
import type { InterviewListItem, SearchMatch } from '@/lib/storage/methods';

export interface Match {
  interview: InterviewListItem;
  byNumber: boolean;
  /** The reference that matched, as the participant was given it. */
  reference: string | null;
  /** The first places the words were said, and in how many places they were said in all. */
  said: SearchMatch[];
  timesSaid: number;
}

const SHOWN_PER_INTERVIEW = 3;

/** Words are searched for anything that is not only a number: a number is an interview's number or a reference. */
export function searchesWords(query: string): boolean {
  const trimmed = query.trim();
  return trimmed.length >= 2 && !/^#?\d+$/.test(trimmed);
}

/**
 * Every interview the query matches, newest first. `said` is null until the
 * store has answered for the words.
 */
export function searchInterviews(query: string, interviews: readonly InterviewListItem[], said: readonly SearchMatch[] | null): Match[] {
  const trimmed = query.trim();
  const number = /^(?:interview\s*)?#?(\d+)$/i.exec(trimmed)?.[1];
  const reference = trimmed.toLowerCase();
  const byInterview = new Map<number, SearchMatch[]>();
  for (const match of said ?? []) byInterview.set(match.number, [...(byInterview.get(match.number) ?? []), match]);
  return interviews.flatMap((interview) => {
    const own = shortInterviewId(interview.id);
    const byNumber = number !== undefined && interview.number === Number(number);
    const byReference = reference.length >= 4 && own.toLowerCase().startsWith(reference);
    const found = byInterview.get(interview.number) ?? [];
    if (!byNumber && !byReference && found.length === 0) return [];
    return [{ interview, byNumber, reference: byReference ? own : null, said: found.slice(0, SHOWN_PER_INTERVIEW), timesSaid: found.length }];
  }).sort((a, b) => b.interview.number - a.interview.number);
}
