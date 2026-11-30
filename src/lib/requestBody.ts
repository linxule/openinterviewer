import { utf8Bytes } from './byteSize';

/** The Content-Type's media type, lower-cased without parameters ('' when absent). */
export function requestMediaType(request: Request): string {
  return (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
}

export type BoundedJsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413 };

/**
 * The body's bytes, or null once they exceed `maximumBytes`. The stream is
 * read chunk by chunk and cancelled as soon as the running total passes the
 * bound, so a body without Content-Length (chunked) is never buffered past it.
 * Throws when the body cannot be read (already used, aborted, not bytes).
 */
async function readBodyBytes(request: Request, maximumBytes: number): Promise<Uint8Array | null> {
  const body = request.body;
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // ArrayBuffer.isView rather than instanceof: the stream may come from another realm.
      if (!ArrayBuffer.isView(value)) throw new TypeError('Request body chunk is not bytes');
      length += value.byteLength;
      if (length > maximumBytes) {
        reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    reader.cancel().catch(() => undefined);
    throw error;
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export const BODY_TOO_LARGE_ERROR = 'Request body is too large';

/** A declared Content-Length over `maximumBytes`: the cut made before any other work. */
export function declaresMoreThan(request: Request, maximumBytes: number): boolean {
  const declaredLength = Number(request.headers.get('content-length'));
  return Number.isFinite(declaredLength) && declaredLength > maximumBytes;
}

/**
 * Parses a JSON object body of at most `maximumBytes`: 413 when a declared
 * Content-Length or the bytes actually sent exceed it, 400 for an unreadable
 * body or anything but a JSON object.
 */
export async function readBoundedJsonObject(
  request: Request,
  maximumBytes: number
): Promise<BoundedJsonObjectResult> {
  if (declaresMoreThan(request, maximumBytes)) return { ok: false, status: 413 };

  try {
    const bytes = await readBodyBytes(request, maximumBytes);
    if (bytes === null) return { ok: false, status: 413 };
    // Decoded as Request.text() decodes (UTF-8, BOM stripped, invalid bytes
    // replaced). Replacement can grow the text, so the decoded length is
    // bounded too, as it was when the whole body was read with text().
    const text = new TextDecoder().decode(bytes);
    if (utf8Bytes(text) > maximumBytes) {
      return { ok: false, status: 413 };
    }
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, status: 400 };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400 };
  }
}

export type BoundedBytesResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: 400 | 413 };

/**
 * A raw body of at most `maximumBytes` (voice clips): 413 when a declared
 * Content-Length or the bytes actually sent exceed it, 400 when unreadable.
 */
export async function readBoundedBytes(request: Request, maximumBytes: number): Promise<BoundedBytesResult> {
  if (declaresMoreThan(request, maximumBytes)) return { ok: false, status: 413 };
  try {
    const bytes = await readBodyBytes(request, maximumBytes);
    return bytes === null ? { ok: false, status: 413 } : { ok: true, bytes };
  } catch {
    return { ok: false, status: 400 };
  }
}

/** A JSON object decoded from bytes (as Request.text() decodes), or null for anything else. */
export function jsonObjectFrom(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
