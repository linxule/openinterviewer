// Reads a provider reply against its format. A reply that does not fit is
// refused whole with a plain Error that names the field, never the provider's
// text; the adapter turns it into an invalid-response failure.

export type Shape = Record<string, unknown>;

export function fail(format: string, field: string, expectation: string): never {
  throw new Error(`invalid ${format}: ${field} ${expectation}`);
}

export function record(format: string, field: string, value: unknown): Shape {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(format, field, 'must be an object');
  return value as Shape;
}

export function list(format: string, field: string, value: unknown, maxItems: number): unknown[] {
  if (!Array.isArray(value) || value.length > maxItems) fail(format, field, `must be an array of at most ${maxItems}`);
  return value;
}

export function text(format: string, field: string, value: unknown, maxChars: number): string {
  if (typeof value !== 'string' || value.length > maxChars) fail(format, field, `must be a string of at most ${maxChars} characters`);
  return value;
}

export function nullableText(format: string, field: string, value: unknown, maxChars: number): string | null {
  return value === null ? null : text(format, field, value, maxChars);
}
