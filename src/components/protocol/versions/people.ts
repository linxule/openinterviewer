'use client';

import { useEffect, useState } from 'react';
import type { StudyRevision } from '@/lib/protocol/types';
import type { ProtocolPort } from '../store';
import { S } from '../strings';

/**
 * The project's people by id, for "saved by" lines: their current name, or
 * their address until they have chosen one. `null` until the list arrives;
 * someone who saved a version and has since left the project is named as such.
 */
export function usePeople(port: ProtocolPort, projectId: string): ReadonlyMap<string, string> | null {
  const [people, setPeople] = useState<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
    let current = true;
    void port.listMembers({ projectId }).then((reply) => {
      if (!current) return;
      setPeople(new Map(reply.status === 'members' ? reply.members.map(({ person }) => [person.id, person.name ?? person.email]) : []));
    });
    return () => { current = false; };
  }, [port, projectId]);
  return people;
}

/** Who saved a version, for a line: 'upgrade', a name, or null while the names are still coming. */
export function savedBy(createdBy: StudyRevision['createdBy'], people: ReadonlyMap<string, string> | null): string | 'upgrade' | null {
  if (createdBy === 'upgrade') return 'upgrade';
  if (!people) return null;
  return people.get(createdBy.by) ?? S.version.formerMember;
}
