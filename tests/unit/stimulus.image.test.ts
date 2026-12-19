// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  MAX_STIMULUS_IMAGE_BYTES,
  validateStimulusImage,
  type StimulusImageMediaType,
} from '@/lib/stimulus/image';

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
const JPEG_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function sizedImage(magic: readonly number[], size: number): string {
  const bytes = new Uint8Array(size);
  bytes.set(magic, 0);
  return base64(bytes);
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('validateStimulusImage', () => {
  it.each([
    ['image/png', PNG_BYTES],
    ['image/jpeg', JPEG_BYTES],
    ['image/webp', WEBP_BYTES],
  ] as const)('accepts %s with matching magic bytes and returns canonical bare base64', (mediaType, bytes) => {
    const result = validateStimulusImage({ mediaType, data: base64(bytes) });
    expect(result).toEqual({ mediaType, data: base64(bytes) });
  });

  it('strips a matching data-URL prefix and MIME whitespace', () => {
    const raw = base64(PNG_BYTES);
    const wrapped = `data:image/png;base64,${raw.slice(0, 8)}\n${raw.slice(8)}`;
    expect(validateStimulusImage({ mediaType: 'image/png', data: `  ${wrapped}  ` })).toEqual({
      mediaType: 'image/png',
      data: raw,
    });
  });

  it('re-encodes non-canonical base64 padding bits to canonical base64', () => {
    // "iVBOR..." style: final character's low bits non-zero still decode, then normalize.
    const canonical = base64(JPEG_BYTES);
    expect(canonical.endsWith('=')).toBe(true);
    const lastIndex = canonical.length - 2;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const code = alphabet.indexOf(canonical[lastIndex]);
    if (code >= 0 && (code & 3) === 0) {
      const nonCanonical = canonical.slice(0, lastIndex) + alphabet[code + 1] + '=';
      const result = validateStimulusImage({ mediaType: 'image/jpeg', data: nonCanonical });
      expect(result).toEqual({ mediaType: 'image/jpeg', data: canonical });
    }
  });

  it('accepts an image of exactly 256 KiB and rejects one byte over', () => {
    const exact = sizedImage(PNG_MAGIC, MAX_STIMULUS_IMAGE_BYTES);
    expect(validateStimulusImage({ mediaType: 'image/png', data: exact })).toEqual({
      mediaType: 'image/png',
      data: exact,
    });

    const over = sizedImage(PNG_MAGIC, MAX_STIMULUS_IMAGE_BYTES + 1);
    expect(validateStimulusImage({ mediaType: 'image/png', data: over })).toBeNull();
  });

  it.each([
    ['image/png', JPEG_BYTES],
    ['image/jpeg', PNG_BYTES],
    ['image/webp', PNG_BYTES],
    ['image/png', WEBP_BYTES],
  ] as const)('rejects %s declared for bytes of a different format', (mediaType: StimulusImageMediaType, bytes) => {
    expect(validateStimulusImage({ mediaType, data: base64(bytes) })).toBeNull();
  });

  it('rejects truncated magic headers and RIFF containers that are not WebP', () => {
    expect(validateStimulusImage({ mediaType: 'image/jpeg', data: base64(Uint8Array.from([0xff, 0xd8])) })).toBeNull();
    const riffNotWebp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]);
    expect(validateStimulusImage({ mediaType: 'image/webp', data: base64(riffNotWebp) })).toBeNull();
  });

  it('rejects wrong or unsupported media types, data-URL MIME mismatch, and malformed base64', () => {
    expect(validateStimulusImage({ mediaType: 'image/gif', data: base64(PNG_BYTES) })).toBeNull();
    expect(validateStimulusImage({ mediaType: 'image/svg+xml', data: base64(PNG_BYTES) })).toBeNull();
    expect(validateStimulusImage({ mediaType: 'image/png', data: `data:image/jpeg;base64,${base64(PNG_BYTES)}` })).toBeNull();
    expect(validateStimulusImage({ mediaType: 'image/png', data: 'not-valid-base64!!' })).toBeNull();
    expect(validateStimulusImage({ mediaType: 'image/png', data: '' })).toBeNull();
    expect(validateStimulusImage(null)).toBeNull();
    expect(validateStimulusImage('data')).toBeNull();
  });
});
