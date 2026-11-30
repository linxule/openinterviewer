// UTF-8 sizes, the unit of every stored and request byte bound.

const encoder = new TextEncoder();

export function utf8Bytes(value: string): number {
  return encoder.encode(value).byteLength;
}

/** UTF-8 bytes of a value's JSON; cyclic or unserializable input fails closed. */
export function serializedBytes(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' ? utf8Bytes(serialized) : Infinity;
  } catch {
    return Infinity;
  }
}
