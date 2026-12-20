// A study's versions kept in memory, or in this browser's localStorage so that
// two tabs share them, answering the Protocol place's port as the object does:
// compare-and-set on the version number, one idempotency key per body. For
// tests and the development page; nothing in a production page imports it.

import { utf8Bytes } from '@/lib/byteSize';
import { sha256Hex } from '@/lib/digest';
import type { Person } from '@/lib/people/types';
import {
  applyInterviewProtocol,
  applyStudyFraming,
  canonicalInterviewProtocolJson,
  canonicalStudyFramingJson,
  extractInterviewProtocol,
  extractStudyFraming,
  sameInterviewProtocol,
  sameRenderedConsentPages,
} from '@/lib/protocol/slices';
import { MAX_STIMULUS_HTML_BYTES, type Protocol, type StudyRevision } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';
import type { RevisionSummary } from '@/lib/storage/methods';
import type { ReadStudyStimulus, UploadStudyStimulus } from './stimulusApi';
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
  /** Stored HTML stimuli by stimulusId, for tests and /dev/protocol. */
  stimuli?: Record<string, { sha256: string; html: string; byteLength: number }>;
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
  const peopleFor = (revisions: readonly StudyRevision[]) => {
    const ids = new Set(
      revisions.flatMap((rev) => [
        ...(rev.createdBy === 'upgrade' ? [] : [rev.createdBy.by]),
        ...rev.protocol.reading.codebook.map((c) => c.addedBy),
      ]),
    );
    return holder.get().people.filter((person) => ids.has(person.id));
  };

  function saveSlice<S>(
    kind: 'interview' | 'framing',
    studyId: string,
    base: S,
    submitted: S,
    idempotencyKey: string,
    canonicalJson: (slice: S) => string | null,
    extractSlice: (protocol: Protocol) => S,
    applySlice: (protocol: Protocol, slice: S) => Protocol,
  ): ReturnType<ProtocolPort['saveStudyFraming']> {
    if (!known(studyId)) return Promise.resolve({ status: 'not-found' });
    const baseJson = canonicalJson(base);
    const submittedJson = canonicalJson(submitted);
    if (baseJson === null || submittedJson === null) return Promise.resolve({ status: 'invalid' });
    const study = holder.get();
    const now = current();
    if (!now) return Promise.resolve({ status: 'not-found' });
    const body = `${kind}:${submittedJson}`;
    const used = study.keys?.[idempotencyKey];
    if (used) {
      return Promise.resolve(
        used.body === body
          ? { status: 'saved', revision: used.revision, current: now, people: peopleFor([now]) }
          : { status: 'key-reused' },
      );
    }
    const validated = validateProtocol(applySlice(now.protocol, submitted));
    if (!validated.ok) return Promise.resolve({ status: 'invalid' });
    if (canonicalJson(extractSlice(now.protocol)) !== baseJson) {
      return Promise.resolve({ status: 'stale', current: now, people: peopleFor([now]) });
    }
    const revision: StudyRevision = {
      studyId: study.studyId,
      revision: now.revision + 1,
      createdAt: Date.now(),
      createdBy: { by: personId },
      protocol: validated.protocol,
    };
    saves.push({ by: personId, expectedRevision: now.revision, protocol: revision.protocol });
    holder.set({
      ...study,
      revisions: [...study.revisions, revision],
      keys: { ...study.keys, [idempotencyKey]: { revision: revision.revision, body } },
    });
    return Promise.resolve({ status: 'saved', revision: revision.revision, current: revision, people: peopleFor([revision]) });
  }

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

    saveInterviewProtocol(input) {
      return saveSlice(
        'interview',
        input.studyId,
        input.base,
        input.interview,
        input.idempotencyKey,
        canonicalInterviewProtocolJson,
        extractInterviewProtocol,
        applyInterviewProtocol,
      );
    },

    saveStudyFraming(input) {
      return saveSlice(
        'framing',
        input.studyId,
        input.base,
        input.framing,
        input.idempotencyKey,
        canonicalStudyFramingJson,
        extractStudyFraming,
        applyStudyFraming,
      );
    },

    async readStudy({ studyId }) {
      return (known(studyId) && studyFound(holder.get())) || { status: 'not-found' };
    },

    async listRevisions({ studyId }) {
      if (!known(studyId)) return { status: 'not-found' };
      const study = holder.get();
      let prev: Protocol | null = null;
      const revisions: RevisionSummary[] = study.revisions.map((revision) => {
        const interviewChanged =
          prev === null
          || !sameInterviewProtocol(extractInterviewProtocol(prev), extractInterviewProtocol(revision.protocol));
        const consentChanged = prev === null || !sameRenderedConsentPages(prev, revision.protocol);
        prev = revision.protocol;
        return {
          revision: revision.revision,
          createdAt: revision.createdAt,
          createdBy: revision.createdBy,
          interviews: study.interviews?.[revision.revision]?.interviews ?? 0,
          inProgress: study.interviews?.[revision.revision]?.inProgress ?? 0,
          interviewChanged,
          consentChanged,
        };
      });
      return { status: 'revisions', revisions, people: peopleNamedBy(study.people, revisions) };
    },

    async readRevision({ studyId, revision }) {
      const found = known(studyId) ? holder.get().revisions.find((candidate) => candidate.revision === revision) : undefined;
      return found ? { status: 'found', revision: found, people: peopleFor([found]) } : { status: 'not-found' };
    },
  };
}

/** In-memory HTML prototype upload and read handlers paired with a `StudyHolder`. */
export function memoryStimulusHandlers(holder: StudyHolder): {
  uploadStimulus: UploadStudyStimulus;
  readStimulus: ReadStudyStimulus;
} {
  return {
    async uploadStimulus(studyId, html) {
      const study = holder.get();
      if (study.studyId !== studyId || study.revisions.length === 0) return { status: 'not-found' };
      if (typeof html !== 'string' || html.trim() === '') return { status: 'invalid' };
      const byteLength = utf8Bytes(html);
      if (byteLength > MAX_STIMULUS_HTML_BYTES) return { status: 'too-large' };
      const sha256 = await sha256Hex(html);
      const existing = Object.entries(study.stimuli ?? {}).find(([, entry]) => entry.sha256 === sha256);
      if (existing) {
        return { status: 'stored', stimulusId: existing[0], sha256, byteLength: existing[1].byteLength };
      }
      const stimulusId = `stim-${sha256.slice(0, 32)}`;
      holder.set({
        ...study,
        stimuli: {
          ...study.stimuli,
          [stimulusId]: { sha256, html, byteLength },
        },
      });
      return { status: 'stored', stimulusId, sha256, byteLength };
    },
    async readStimulus(studyId, stimulusId) {
      const study = holder.get();
      if (study.studyId !== studyId) return { status: 'not-found' };
      const found = study.stimuli?.[stimulusId];
      if (!found) return { status: 'not-found' };
      return { status: 'found', stimulusId, html: found.html, sha256: found.sha256, byteLength: found.byteLength };
    },
  };
}
