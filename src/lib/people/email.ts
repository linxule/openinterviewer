/** The `people` table's bound on an address. */
const MAX_EMAIL_CHARS = 320;

/** One `@` with something before it and a dotted domain after it; no space, control or invisible character anywhere. */
const ADDRESS = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

/**
 * An address as it is stored and compared: trimmed and lowercased. Null when
 * it is not one, so nobody is ever stored under an address no sign-in can
 * assert.
 */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL_CHARS && ADDRESS.test(email) ? email : null;
}
