// The researcher's working draft, kept in this tab's sessionStorage under the
// person, the study and the version the draft started from. Another person or
// another tab never reads it; when an orthogonal slice advances the study's
// version in this tab (such as editing study framing on Overview), the stored
// baseSlice lets Interview protocol rebase the draft seamlessly without loss.
// Every access is wrapped: storage can be missing, full or refused, and then
// the draft lives in memory only and the page says so.

import { isInterviewLanguage } from '@/lib/i18n/languages';
import { projectProtocol } from '@/lib/protocol/project';
import { canonicalInterviewProtocolJson, type InterviewProtocolSlice } from '@/lib/protocol/slices';
import type { Protocol } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';
import { isProviderType } from '@/lib/providerRegistry';

export interface DraftKey {
  personId: string;
  studyId: string;
  /** The version the draft started from; 0 for a study not saved yet. */
  startingVersion: number;
}

export interface StoredInterviewDraft {
  protocol: Protocol;
  at: number;
  baseSlice?: InterviewProtocolSlice;
}

/** This tab's sessionStorage, or null where the browser refuses it. Two tabs never share it. */
export function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const draftPrefix = (personId: string, studyId: string) => `oi:interview-protocol:${personId}:${studyId}:`;

const draftName = ({ personId, studyId, startingVersion }: DraftKey) =>
  `${draftPrefix(personId, studyId)}${startingVersion}`;

function isStoredInterviewBaseSlice(value: unknown): value is InterviewProtocolSlice {
  if (canonicalInterviewProtocolJson(value as InterviewProtocolSlice) === null) return false;
  const candidate = value as InterviewProtocolSlice;
  if (candidate.languages.length === 0 || !candidate.languages.every(isInterviewLanguage)) return false;
  return isProviderType(candidate.model.provider);
}

function parseStoredDraft(rawJson: string | null): StoredInterviewDraft | null {
  const stored = JSON.parse(rawJson ?? 'null') as unknown;
  if (typeof stored !== 'object' || stored === null) return null;
  const { protocol, at, baseSlice } = stored as { protocol?: unknown; at?: unknown; baseSlice?: unknown };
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
  return {
    protocol: checked.ok ? checked.protocol : projectProtocol(protocol),
    at,
    ...(isStoredInterviewBaseSlice(baseSlice) ? { baseSlice } : {}),
  };
}

/** A stored draft with the protocol's shape. A draft may lack words a save needs, but not be a different kind of value. */
export function readDraft(storage: Storage | null, key: DraftKey): StoredInterviewDraft | null {
  try {
    return parseStoredDraft(storage?.getItem(draftName(key)) ?? null);
  } catch {
    return null;
  }
}

/**
 * Finds the most recent saved-study draft (`startingVersion > 0`) for this
 * person and study in this tab, so an unsaved draft can rebase when another
 * place (such as Overview or Analysis protocol) advances the study's version.
 */
export function readLatestTabDraft(
  storage: Storage | null,
  personId: string,
  studyId: string,
): (StoredInterviewDraft & { startingVersion: number }) | null {
  if (!storage) return null;
  try {
    const prefix = draftPrefix(personId, studyId);
    let best: (StoredInterviewDraft & { startingVersion: number }) | null = null;
    for (let i = 0; i < storage.length; i += 1) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(prefix)) continue;
      const suffix = storageKey.slice(prefix.length);
      if (!/^[1-9]\d{0,8}$/.test(suffix)) continue;
      const startingVersion = Number(suffix);
      let parsed: StoredInterviewDraft | null = null;
      try {
        parsed = parseStoredDraft(storage.getItem(storageKey));
      } catch {
        parsed = null;
      }
      if (!parsed) continue;
      if (
        !best
        || parsed.at > best.at
        || (parsed.at === best.at && startingVersion > best.startingVersion)
      ) {
        best = { ...parsed, startingVersion };
      }
    }
    return best;
  } catch {
    return null;
  }
}

/** Removes saved-study draft keys (`startingVersion > 0`) for this person and study, optionally keeping one version. */
export function clearSavedTabDrafts(
  storage: Storage | null,
  personId: string,
  studyId: string,
  keepStartingVersion?: number,
): void {
  if (!storage) return;
  try {
    const prefix = draftPrefix(personId, studyId);
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(prefix)) continue;
      const suffix = storageKey.slice(prefix.length);
      if (!/^[1-9]\d{0,8}$/.test(suffix)) continue;
      if (keepStartingVersion !== undefined && Number(suffix) === keepStartingVersion) continue;
      toRemove.push(storageKey);
    }
    for (const storageKey of toRemove) {
      storage.removeItem(storageKey);
    }
  } catch {
    // Nothing more can be done; a draft that stays behind is only ever read by this person in this tab.
  }
}

/** True only when the draft is stored. */
export function writeDraft(
  storage: Storage | null,
  key: DraftKey,
  protocol: Protocol,
  at: number,
  baseSlice?: InterviewProtocolSlice,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      draftName(key),
      JSON.stringify(baseSlice !== undefined ? { protocol, baseSlice, at } : { protocol, at }),
    );
    if (key.startingVersion > 0) {
      clearSavedTabDrafts(storage, key.personId, key.studyId, key.startingVersion);
    }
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
