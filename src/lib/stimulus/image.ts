// Pure, runtime-portable validation for ephemeral prototype view snapshots.
// Images are validated at the request boundary, passed to the interviewer model
// for that single turn, and never persisted.

export const STIMULUS_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type StimulusImageMediaType = (typeof STIMULUS_IMAGE_MEDIA_TYPES)[number];

/** Maximum decoded binary image payload (256 KiB). */
export const MAX_STIMULUS_IMAGE_BYTES = 262_144;

/** Maximum canonical base64 character length for MAX_STIMULUS_IMAGE_BYTES (349,528). */
export const MAX_STIMULUS_IMAGE_BASE64_CHARS = Math.ceil(MAX_STIMULUS_IMAGE_BYTES / 3) * 4;

/** Upper bound on raw untrusted input before stripping a data-URL prefix and MIME whitespace. */
const MAX_RAW_DATA_CHARS = MAX_STIMULUS_IMAGE_BASE64_CHARS + 16_384;

const DATA_URL_PREFIX_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,/i;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;

export interface StimulusImage {
  mediaType: StimulusImageMediaType;
  /** Standard bare base64 without a `data:...;base64,` prefix. */
  data: string;
}

function isStimulusImageMediaType(value: unknown): value is StimulusImageMediaType {
  return typeof value === 'string' && (STIMULUS_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

function matchesBytes(binary: string, offset: number, expected: readonly number[]): boolean {
  if (binary.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (binary.charCodeAt(offset + i) !== expected[i]) return false;
  }
  return true;
}

function hasMagicBytes(binary: string, mediaType: StimulusImageMediaType): boolean {
  switch (mediaType) {
    case 'image/png':
      return matchesBytes(binary, 0, PNG_MAGIC);
    case 'image/jpeg':
      return matchesBytes(binary, 0, JPEG_MAGIC);
    case 'image/webp':
      return binary.length >= 12 && matchesBytes(binary, 0, RIFF_MAGIC) && matchesBytes(binary, 8, WEBP_MAGIC);
  }
}

/**
 * Validates an untrusted ephemeral prototype snapshot payload, verifying its
 * declared media type, strict base64 syntax, decoded byte bound (1..256 KiB),
 * and magic bytes. Returns normalized bare canonical base64, or null.
 */
export function validateStimulusImage(value: unknown): StimulusImage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (!isStimulusImageMediaType(candidate.mediaType) || typeof candidate.data !== 'string') return null;

  const { mediaType } = candidate;
  if (candidate.data.length === 0 || candidate.data.length > MAX_RAW_DATA_CHARS) return null;

  let raw = candidate.data.trim();
  if (/^data:/i.test(raw)) {
    const match = DATA_URL_PREFIX_RE.exec(raw);
    if (!match || match[1].toLowerCase() !== mediaType) return null;
    raw = raw.slice(match[0].length);
  }

  const cleaned = raw.replace(/[ \t\r\n]+/g, '');
  if (
    cleaned.length === 0
    || cleaned.length > MAX_STIMULUS_IMAGE_BASE64_CHARS
    || cleaned.length % 4 !== 0
    || !STRICT_BASE64_RE.test(cleaned)
  ) {
    return null;
  }

  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    return null;
  }

  if (binary.length < 1 || binary.length > MAX_STIMULUS_IMAGE_BYTES) return null;
  if (!hasMagicBytes(binary, mediaType)) return null;

  return { mediaType, data: btoa(binary) };
}
