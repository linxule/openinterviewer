// What the interview page keeps in the browser, each in its own place so that
// neither overwrites the other: the answer on its way, until the store has it,
// and the answer being written. Kept for the tab, so a reload loses neither.
// The conversation itself is read from the store.

import type { StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';

export type Answer = {
  messageId: string;
  text: string;
  stimulusEvents?: StimulusMilestoneEvent[];
  stimulusImage?: StimulusImage;
};

const OUTGOING = 'oi:outgoing:';
const DRAFT = 'oi:draft:';

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A browser that refuses storage keeps the text in the page only. */
function write(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Nothing to do.
  }
}

export function readUnsent(handle: string): { outgoing: Answer | null; draft: string } {
  let outgoing: Answer | null = null;
  try {
    outgoing = JSON.parse(read(OUTGOING + handle) ?? 'null') as Answer | null;
  } catch {
    // An unreadable entry is no answer.
  }
  return { outgoing, draft: read(DRAFT + handle) ?? '' };
}

/** The answer sent and not yet known to be stored: sending it again is the same answer. */
export function keepOutgoing(handle: string, answer: Answer | null): void {
  write(OUTGOING + handle, answer === null ? null : JSON.stringify(answer));
}

export function keepDraft(handle: string, text: string): void {
  write(DRAFT + handle, text === '' ? null : text);
}
