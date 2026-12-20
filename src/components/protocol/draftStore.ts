// The researcher's working draft, kept in this tab's sessionStorage under the
// person, the study and the version the draft started from. Another person,
// another tab or another starting version never reads it. Every access is
// wrapped: storage can be missing, full or refused, and then the draft lives
// in memory only and the page says so.

import { projectProtocol } from '@/lib/protocol/project';
import type { Protocol } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';

export interface DraftKey {
  personId: string;
  studyId: string;
  /** The version the draft started from; 0 for a study not saved yet. */
  startingVersion: number;
}

/** This tab's sessionStorage, or null where the browser refuses it. Two tabs never share it. */
export function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const draftName = ({ personId, studyId, startingVersion }: DraftKey) =>
  `oi:interview-protocol:${personId}:${studyId}:${startingVersion}`;

/** A stored draft with the protocol's shape. A draft may lack words a save needs, but not be a different kind of value. */
export function readDraft(storage: Storage | null, key: DraftKey): { protocol: Protocol; at: number } | null {
  try {
    const stored = JSON.parse(storage?.getItem(draftName(key)) ?? 'null') as unknown;
    if (typeof stored !== 'object' || stored === null) return null;
    const { protocol, at } = stored as { protocol?: unknown; at?: unknown };
    if (typeof at !== 'number' || typeof protocol !== 'object' || protocol === null) return null;
    const rawStimulus = (protocol as { stimulus?: unknown }).stimulus;
    if (rawStimulus !== undefined && rawStimulus !== null) {
      if (typeof rawStimulus !== 'object' || Array.isArray(rawStimulus)) return null;
      const stim = rawStimulus as Record<string, unknown>;
      if (typeof stim.title !== 'string' || typeof stim.task !== 'string') return null;
      if (typeof stim.source !== 'object' || stim.source === null || Array.isArray(stim.source)) return null;
      const src = stim.source as Record<string, unknown>;
      if (src.kind === 'url' && typeof src.url !== 'string') return null;
      if (src.kind === 'html' && (typeof src.stimulusId !== 'string' || typeof src.sha256 !== 'string')) return null;
      if (src.kind !== 'url' && src.kind !== 'html') return null;
    }
    const checked = validateProtocol(protocol);
    if (
      !checked.ok
      && checked.problems.some((problem) =>
        problem.kind === 'no-languages'
        || (problem.kind === 'invalid' && problem.path[0] !== 'stimulus'))
    ) {
      return null;
    }
    return { protocol: checked.ok ? checked.protocol : projectProtocol(protocol), at };
  } catch {
    return null;
  }
}

/** True only when the draft is stored. */
export function writeDraft(storage: Storage | null, key: DraftKey, protocol: Protocol, at: number): boolean {
  if (!storage) return false;
  try {
    storage.setItem(draftName(key), JSON.stringify({ protocol, at }));
    return true;
  } catch {
    clearDraft(storage, key);
    return false;
  }
}

export function clearDraft(storage: Storage | null, key: DraftKey): void {
  try {
    storage?.removeItem(draftName(key));
  } catch {
    // Nothing more can be done; a draft that stays behind is only ever read by this person in this tab.
  }
}

/**
 * The consent sentences a setting offered and this person added, per study.
 * An offer is made once: after the sentence is added, removing it never
 * brings the offer back.
 */
export type SentenceOffer = `voice:${string}` | 'interviewerVoice:provider' | 'unfinished:keep' | 'stimulus' | 'stimulus:observed';

const offersName = (personId: string, studyId: string) => `oi:protocol-offers:${personId}:${studyId}`;

export function readUsedOffers(personId: string, studyId: string): SentenceOffer[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(offersName(personId, studyId)) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((offer): offer is SentenceOffer => typeof offer === 'string') : [];
  } catch {
    return [];
  }
}

export function writeUsedOffers(personId: string, studyId: string, offers: SentenceOffer[]): void {
  try {
    window.localStorage.setItem(offersName(personId, studyId), JSON.stringify(offers));
  } catch {
    // The offer is still remembered on this page.
  }
}
