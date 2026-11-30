// What the Protocol place asks of the study's store, in the browser: the 6.0
// methods it calls, with their own inputs and replies (`src/lib/storage/methods.ts`).
// The route adds the signed-in actor and the time; nothing else is reshaped.
// The page that renders the place supplies it; tests and the dev page use
// `memoryPort`.

import type { MethodInput, MethodName, MethodReply } from '@/lib/storage/methods';

/** Omit that keeps each member of a union (an input such as `saveRevision`'s is one). */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** One method as the browser calls it. */
export type PortCall<M extends MethodName> = (input: Without<MethodInput<M>, 'actor' | 'now'>) => Promise<MethodReply<M>>;

export interface ProtocolPort {
  saveRevision: PortCall<'saveRevision'>;
  /** The study's version now: after an ambiguous save, and for "Use saved version". */
  readStudy: PortCall<'readStudy'>;
  listRevisions: PortCall<'listRevisions'>;
  /** One version as it was saved. */
  readRevision: PortCall<'readRevision'>;
  /** The project's people: the names beside each version. */
  listMembers: PortCall<'listMembers'>;
}

export type SaveReply = MethodReply<'saveRevision'>;
