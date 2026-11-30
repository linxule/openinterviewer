// A study's versions kept in memory, or in this browser's localStorage so that
// two tabs share them, answering the Protocol place's port as the object does:
// compare-and-set on the version number, one idempotency key per body. For
// tests and the development page; nothing in a production page imports it.

import type { Person } from '@/lib/people/types';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import type { RevisionSummary } from '@/lib/storage/methods';
import type { StudyFound } from './store';
import type { ProtocolPort } from './store';

export interface MemoryStudy {
  studyId: string;
  projectId: string;
  /** Oldest first. */
  revisions: StudyRevision[];
  /** Everyone who saved a version or reads one: a reply names the ones its ids name. */
  people: Person[];
  /** Kept and open interviews per version, for the versions list. */
  interviews?: Record<number, { interviews: number; inProgress: number }>;
  /** Idempotency keys already used, with the version each saved and the body it carried. */
  keys?: Record<string, { revision: number; body: string }>;
}

export interface StudyHolder {
  get(): MemoryStudy;
  set(next: MemoryStudy): void;
}

export function heldInMemory(initial: MemoryStudy): StudyHolder {
  let study = initial;
  return { get: () => study, set: (next) => { study = next; } };
}

/** Shared by every tab of this browser on this origin; falls back to memory where storage is refused. */
export function heldInBrowser(name: string, initial: () => MemoryStudy): StudyHolder {
  const memory = heldInMemory(initial());
  const read = (): MemoryStudy | null => {
    try {
      const stored = window.localStorage.getItem(name);
      return stored ? (JSON.parse(stored) as MemoryStudy) : null;
    } catch {
      return null;
    }
  };
  if (!read()) {
    try { window.localStorage.setItem(name, JSON.stringify(memory.get())); } catch { /* memory only */ }
  }
  return {
    get: () => read() ?? memory.get(),
    set: (next) => {
      memory.set(next);
      try { window.localStorage.setItem(name, JSON.stringify(next)); } catch { /* memory only */ }
    },
  };
}

/** Exactly the people the versions' ids name, as a reply carries them (ruling 26). */
export function peopleNamedBy(people: readonly Person[], revisions: readonly Pick<StudyRevision, 'createdBy'>[]): Person[] {
  const ids = new Set(revisions.flatMap(({ createdBy }) => (createdBy === 'upgrade' ? [] : [createdBy.by])));
  return people.filter((person) => ids.has(person.id));
}

/** `readStudy`'s found reply for a study held here, or null before its first version. */
export function studyFound(study: MemoryStudy): StudyFound | null {
  const now = study.revisions.at(-1);
  if (!now) return null;
  return {
    status: 'found',
    study: {
      id: study.studyId,
      projectId: study.projectId,
      revision: now.revision,
      collecting: 'open',
      createdAt: study.revisions[0].createdAt,
      updatedAt: now.createdAt,
    },
    current: now,
    people: peopleNamedBy(study.people, [now]),
  };
}

export interface SaveRecord {
  by: string;
  expectedRevision: number;
  protocol: Protocol;
}

/** The port as one person sees it. `saves` records every save asked for, in order. */
export function memoryPort(holder: StudyHolder, personId: string, saves: SaveRecord[] = []): ProtocolPort {
  const current = () => holder.get().revisions.at(-1) ?? null;
  const known = (studyId: string) => holder.get().studyId === studyId;
  const peopleFor = (revisions: readonly Pick<StudyRevision, 'createdBy'>[]) => peopleNamedBy(holder.get().people, revisions);

  return {
    async saveRevision(input) {
      if (!known(input.studyId)) return { status: 'not-found' };
      saves.push({ by: personId, expectedRevision: input.expectedRevision, protocol: input.protocol });
      const study = holder.get();
      const body = JSON.stringify(input.protocol);
      const used = study.keys?.[input.idempotencyKey];
      if (used) return used.body === body ? { status: 'saved', revision: used.revision } : { status: 'key-reused' };
      const now = current();
      if (input.expectedRevision !== (now?.revision ?? 0)) return now ? { status: 'stale', current: now, people: peopleFor([now]) } : { status: 'not-found' };
      const revision: StudyRevision = {
        studyId: study.studyId,
        revision: input.expectedRevision + 1,
        createdAt: Date.now(),
        createdBy: { by: personId },
        protocol: input.protocol,
      };
      holder.set({
        ...study,
        revisions: [...study.revisions, revision],
        keys: { ...study.keys, [input.idempotencyKey]: { revision: revision.revision, body } },
      });
      return { status: 'saved', revision: revision.revision };
    },

    async readStudy({ studyId }) {
      return (known(studyId) && studyFound(holder.get())) || { status: 'not-found' };
    },

    async listRevisions({ studyId }) {
      if (!known(studyId)) return { status: 'not-found' };
      const study = holder.get();
      const revisions: RevisionSummary[] = study.revisions.map((revision) => ({
        revision: revision.revision,
        createdAt: revision.createdAt,
        createdBy: revision.createdBy,
        interviews: study.interviews?.[revision.revision]?.interviews ?? 0,
        inProgress: study.interviews?.[revision.revision]?.inProgress ?? 0,
      }));
      return { status: 'revisions', revisions, people: peopleFor(revisions) };
    },

    async readRevision({ studyId, revision }) {
      const found = known(studyId) ? holder.get().revisions.find((candidate) => candidate.revision === revision) : undefined;
      return found ? { status: 'found', revision: found, people: peopleFor([found]) } : { status: 'not-found' };
    },
  };
}
