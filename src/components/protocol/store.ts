// What the Protocol place needs from the study's store, in the browser. The
// page that renders the place supplies it over the researcher routes; the
// replies are section 3.2's `saveRevision` replies as the browser sees them,
// with the saving person's id resolved to their current name.

import type { Protocol, StudyRevision } from '@/lib/protocol/types';

/** A saved version as the place shows it: the revision and the name of whoever saved it. */
export interface ShownVersion {
  revision: StudyRevision;
  /** The saving person's current name; null when unknown or for the 5.4 conversion. */
  savedBy: string | null;
}

export type SaveReply =
  | { status: 'saved'; revision: number }
  /** Someone saved first; `current` is the study's version now. */
  | { status: 'stale'; current: ShownVersion }
  | { status: 'key-reused' }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'held' }
  | { status: 'unavailable' }
  /** The request may have been stored; only a read can tell. */
  | { status: 'ambiguous' };

export type CurrentReply = { status: 'current'; version: ShownVersion } | { status: 'unavailable' };

export interface ProtocolStore {
  save(input: { expectedRevision: number; protocol: Protocol; idempotencyKey: string }): Promise<SaveReply>;
  /** The study's version now, after an ambiguous save. */
  current(): Promise<CurrentReply>;
}
