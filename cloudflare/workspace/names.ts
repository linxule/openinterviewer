// A reply that carries a person's id carries that person, so a screen shows
// "Ben saved version 6" without a second read. Every researcher read that
// names an author calls this with exactly the ids in its reply.

import type { Person } from '../../src/lib/people/types';

export type PersonRow = { id: string; email: string; name: string | null; installation_owner: number };

export function personOf(row: PersonRow): Person {
  return { id: row.id, email: row.email, name: row.name, installationOwner: row.installation_owner === 1 };
}

/** The people behind `ids`, each once, in id order; an id nobody has is left out. */
export function peopleByIds(ws: { sql: SqlStorage }, ids: Iterable<string>): Person[] {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  return ws.sql
    .exec<PersonRow>(
      'SELECT id, email, name, installation_owner FROM people WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
      JSON.stringify(wanted),
    )
    .toArray()
    .map(personOf);
}
