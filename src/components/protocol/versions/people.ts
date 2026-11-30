import type { Person } from '@/lib/people/types';
import type { StudyRevision } from '@/lib/protocol/types';

/** How a person is named on a line: their name, or their address until they have chosen one. */
export const nameOf = (person: Pick<Person, 'name' | 'email'>) => person.name ?? person.email;

/**
 * Who saved a version, for a line: 'upgrade', or the person as the reply that
 * carried the version names them (ruling 26: a reply carries exactly the
 * people its ids name). Null only if a reply left someone out.
 */
export function savedBy(createdBy: StudyRevision['createdBy'], people: readonly Person[]): string | 'upgrade' | null {
  if (createdBy === 'upgrade') return 'upgrade';
  const person = people.find((candidate) => candidate.id === createdBy.by);
  return person ? nameOf(person) : null;
}
