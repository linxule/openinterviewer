export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A trimmed UUID v4 Idempotency-Key, or null. */
export function parseIdempotencyKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  return UUID_V4.test(key) ? key : null;
}
