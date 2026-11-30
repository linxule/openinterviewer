// The one thing the interview page keeps in the browser: the answer being
// written, or sent and not yet known to be stored. Kept for the tab, so a
// reload does not lose it. The conversation itself is read from the store.

export type Answer = { messageId: string; text: string };
/** With a `messageId` the text was sent: sending the same words again is the same answer. */
export type Unsent = Answer | { text: string };

const key = (handle: string) => `oi:unsent:${handle}`;

export function readUnsent(handle: string): Unsent | null {
  try {
    const raw = sessionStorage.getItem(key(handle));
    return raw === null ? null : JSON.parse(raw) as Unsent;
  } catch {
    return null;
  }
}

/** A browser that refuses storage keeps the text in the page only. */
export function writeUnsent(handle: string, unsent: Unsent | null): void {
  try {
    if (unsent === null || unsent.text === '') sessionStorage.removeItem(key(handle));
    else sessionStorage.setItem(key(handle), JSON.stringify(unsent));
  } catch {
    // Nothing to do.
  }
}
