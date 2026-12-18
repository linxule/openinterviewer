// What the Interviews place, the passages and the memos need from the study's
// store, in the browser. Each call is one of the storage methods as declared
// in src/lib/storage/methods.ts: the route that serves it adds who is asking,
// the time and the budget, and returns the method's reply unchanged.

import type { Person } from '@/lib/people/types';
import type { InterviewListItem, MethodInput, MethodName, MethodReply } from '@/lib/storage/methods';
import { collectPages } from '@/lib/storage/pages';

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A storage method as the browser calls it. */
export type Call<M extends MethodName> = (input: Without<MethodInput<M>, 'actor' | 'now' | 'budget'>) => Promise<MethodReply<M>>;

export type Port<M extends MethodName> = { readonly [K in M]: Call<K> };

export type MemosPort = Port<'listMemos' | 'addMemo' | 'editMemo' | 'deleteMemo'>;

export type PassagesPort = Port<'listReadings' | 'addPassage' | 'addCode' | 'setDecision' | 'requestReading'>;

export type InterviewsPort = MemosPort & PassagesPort & Port<'listInterviews' | 'readInterview' | 'importInterview' | 'deleteInterview' | 'searchInterviews'>;

const unavailable = async () => ({ status: 'unavailable' as const });

export const UNSERVED_INTERVIEWS_PORT: InterviewsPort = {
  listInterviews: unavailable,
  searchInterviews: unavailable,
  readInterview: unavailable,
  importInterview: unavailable,
  deleteInterview: unavailable,
  listReadings: unavailable,
  requestReading: unavailable,
  addPassage: unavailable,
  addCode: unavailable,
  setDecision: unavailable,
  listMemos: unavailable,
  addMemo: unavailable,
  editMemo: unavailable,
  deleteMemo: unavailable,
};

/** The study as the shell read it once for all of its places: the study, its current version and the people that reply names. */
export type StudyFound = Extract<MethodReply<'readStudy'>, { status: 'found' }>;

/** A person's name as readers see it: the name they chose, or their address until they choose one. */
export function personName(people: readonly Person[], id: string): string | null {
  const person = people.find((entry) => entry.id === id);
  return person ? person.name ?? person.email : null;
}

/** Every kept interview of a study, assembled across continuation pages. */
export async function listAllInterviews(
  port: Pick<InterviewsPort, 'listInterviews'>,
  studyId: string,
): Promise<{ status: 'interviews'; interviews: InterviewListItem[] } | Exclude<MethodReply<'listInterviews'>, { status: 'interviews' }>> {
  const collected = await collectPages(
    (cursor) => port.listInterviews({ studyId, ...(cursor ? { cursor } : {}) }),
    'interviews',
    (page) => page.interviews,
    (item) => item.id,
  );
  return collected.status === 'interviews' ? { status: 'interviews', interviews: collected.items } : collected;
}

/** The people several replies named, each once; a later reply's word on a person stands. */
export function withPeople(known: readonly Person[], named: readonly Person[]): Person[] {
  return [...new Map([...known, ...named].map((person) => [person.id, person])).values()];
}
