import { crc32 } from '../export/zipStream.ts';

/** Maximum accepted compressed `.docx` archive size (4 MiB). */
export const MAX_DOCX_BYTES = 4 * 1024 * 1024;

/** Maximum accepted uncompressed `word/document.xml` size (8 MiB). */
export const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;

/** Maximum central directory entries accepted in a `.docx` ZIP archive. */
export const MAX_DOCX_ZIP_ENTRIES = 512;

export type DocxErrorReason = 'empty' | 'too-large' | 'invalid-docx';

export interface DocxReadOptions {
  /** Override maximum uncompressed `word/document.xml` bytes (clamped to `[0, MAX_DOCX_XML_BYTES]`). */
  maxXmlBytes?: number;
}

export type DocxZipReadResult =
  | { ok: true; xml: string; xmlByteLength: number }
  | { ok: false; reason: DocxErrorReason; error: string };

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTED = 0x0040;
const FLAG_CD_ENCRYPTED = 0x2000;
const ENCRYPTED_FLAGS_MASK = FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTED | FLAG_CD_ENCRYPTED;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_UNICODE_PATH = 0x7075;

const EOCD_MIN_BYTES = 22;
const EOCD_MAX_COMMENT_BYTES = 0xffff;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const INFLATE_FEED_CHUNK_BYTES = 512;

const DOCUMENT_XML_PATH = 'word/document.xml';

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

interface ZipEntry {
  dataStart: number;
  compressedSize: number;
  uncompressedSize: number;
  crc: number;
  method: number;
}

function fail(reason: DocxErrorReason, error: string): { ok: false; reason: DocxErrorReason; error: string } {
  return { ok: false, reason, error };
}

/** True when `bytes` begins with a ZIP local-header (`PK\x03\x04`) or empty-archive (`PK\x05\x06`) signature. */
export function hasZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

/** True when `bytes` begins with an OLE2 Compound Binary File (`.doc`) signature. */
export function hasOle2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

function isSafeArchivePath(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes(':')) return false;
  if (/[\u0000-\u001F\u007F]/.test(name)) return false;
  const segments = name.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '..' || seg === '.') return false;
    // Allow a single trailing slash for directory entries, but disallow empty interior segments (`a//b`).
    if (seg === '' && i !== segments.length - 1) return false;
  }
  return true;
}

function validateExtraFields(view: DataView, start: number, length: number): boolean {
  const end = start + length;
  let cursor = start;
  while (cursor < end) {
    if (cursor + 4 > end) return false;
    const headerId = view.getUint16(cursor, true);
    const dataSize = view.getUint16(cursor + 2, true);
    // Reject Zip64 and Info-ZIP Unicode path overrides that create ambiguous sizes or names.
    if (headerId === EXTRA_ZIP64 || headerId === EXTRA_UNICODE_PATH) return false;
    cursor += 4 + dataSize;
    if (cursor > end) return false;
  }
  return true;
}

function locateDocumentEntry(
  bytes: Uint8Array,
  maxXmlBytes: number
): { ok: true; entry: ZipEntry } | { ok: false; reason: DocxErrorReason; error: string } {
  if (bytes.length === 0) {
    return fail('empty', 'Word document is empty.');
  }
  if (bytes.length > MAX_DOCX_BYTES) {
    return fail('too-large', 'Word document exceeds the 4 MiB size limit.');
  }
  if (hasOle2Magic(bytes)) {
    return fail(
      'invalid-docx',
      'Legacy .doc files are not supported. Save the document as .docx or .txt in Word and try again.'
    );
  }
  if (!hasZipMagic(bytes)) {
    return fail('invalid-docx', 'File is not a valid .docx archive.');
  }
  if (bytes.length < EOCD_MIN_BYTES) {
    return fail('invalid-docx', 'Word document ZIP archive is truncated.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.length - EOCD_MIN_BYTES - EOCD_MAX_COMMENT_BYTES);
  let eocdOffset = -1;
  for (let offset = bytes.length - EOCD_MIN_BYTES; offset >= minEocdOffset; offset -= 1) {
    if (
      view.getUint32(offset, true) === EOCD_SIGNATURE &&
      offset + EOCD_MIN_BYTES + view.getUint16(offset + 20, true) === bytes.length
    ) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    return fail('invalid-docx', 'Word document ZIP directory header is missing or truncated.');
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    return fail('invalid-docx', 'Multi-disk and Zip64 Word archives are not supported.');
  }
  if (totalEntries === 0xffff) {
    return fail('invalid-docx', 'Zip64 Word archives are not supported.');
  }
  if (totalEntries > MAX_DOCX_ZIP_ENTRIES) {
    return fail('invalid-docx', 'Word document archive contains too many entries.');
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return fail('invalid-docx', 'Zip64 Word archives are not supported.');
  }
  if (cdOffset + cdSize !== eocdOffset) {
    return fail('invalid-docx', 'Word document ZIP central directory bounds are invalid.');
  }

  const seenNames = new Set<string>();
  let cursor = cdOffset;
  let documentEntry: ZipEntry | null = null;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + CENTRAL_HEADER_BYTES > eocdOffset) {
      return fail('invalid-docx', 'Word document ZIP central directory is truncated.');
    }
    if (view.getUint32(cursor, true) !== CENTRAL_HEADER_SIGNATURE) {
      return fail('invalid-docx', 'Word document ZIP central directory entry is invalid.');
    }

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const diskStart = view.getUint16(cursor + 34, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if ((flags & ENCRYPTED_FLAGS_MASK) !== 0) {
      return fail('invalid-docx', 'Encrypted Word documents are not supported.');
    }
    if (diskStart !== 0) {
      return fail('invalid-docx', 'Multi-disk Word archives are not supported.');
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      return fail('invalid-docx', 'Word document uses an unsupported ZIP compression method.');
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      return fail('invalid-docx', 'Zip64 Word archives are not supported.');
    }
    if (method === METHOD_STORE && compressedSize !== uncompressedSize) {
      return fail('invalid-docx', 'Word document ZIP stored entry sizes do not match.');
    }

    const nameStart = cursor + CENTRAL_HEADER_BYTES;
    const extraStart = nameStart + nameLength;
    const nextCursor = extraStart + extraLength + commentLength;
    if (nextCursor > eocdOffset) {
      return fail('invalid-docx', 'Word document ZIP entry metadata is truncated.');
    }

    const name = decodeUtf8Strict(bytes.subarray(nameStart, extraStart));
    if (name === null || !isSafeArchivePath(name) || seenNames.has(name)) {
      return fail('invalid-docx', 'Word document ZIP archive contains an unsafe or duplicate path.');
    }
    seenNames.add(name);

    if (!validateExtraFields(view, extraStart, extraLength)) {
      return fail('invalid-docx', 'Word document ZIP extra fields are invalid or unsupported.');
    }

    if (localHeaderOffset + LOCAL_HEADER_BYTES > cdOffset) {
      return fail('invalid-docx', 'Word document ZIP local header is truncated.');
    }
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_HEADER_SIGNATURE) {
      return fail('invalid-docx', 'Word document ZIP local header signature is invalid.');
    }

    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    const localMethod = view.getUint16(localHeaderOffset + 8, true);
    if ((localFlags & ENCRYPTED_FLAGS_MASK) !== 0) {
      return fail('invalid-docx', 'Encrypted Word documents are not supported.');
    }
    if ((flags & FLAG_DATA_DESCRIPTOR) !== (localFlags & FLAG_DATA_DESCRIPTOR)) {
      return fail('invalid-docx', 'Word document ZIP local header flags do not match central directory.');
    }
    if (localMethod !== method) {
      return fail('invalid-docx', 'Word document ZIP local header does not match central directory.');
    }

    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const localNameStart = localHeaderOffset + LOCAL_HEADER_BYTES;
    const localExtraStart = localNameStart + localNameLength;
    const dataStart = localExtraStart + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      return fail('invalid-docx', 'Word document ZIP entry data is truncated.');
    }

    const localName = decodeUtf8Strict(bytes.subarray(localNameStart, localExtraStart));
    if (localName !== name) {
      return fail('invalid-docx', 'Word document ZIP local header name does not match central directory.');
    }
    if (!validateExtraFields(view, localExtraStart, localExtraLength)) {
      return fail('invalid-docx', 'Word document ZIP local extra fields are invalid or unsupported.');
    }

    if ((localFlags & FLAG_DATA_DESCRIPTOR) !== 0) {
      const hasSignedDescriptor =
        dataEnd + 16 <= cdOffset &&
        view.getUint32(dataEnd, true) === DATA_DESCRIPTOR_SIGNATURE &&
        view.getUint32(dataEnd + 4, true) === crc &&
        view.getUint32(dataEnd + 8, true) === compressedSize &&
        view.getUint32(dataEnd + 12, true) === uncompressedSize;
      const hasBareDescriptor =
        !hasSignedDescriptor &&
        dataEnd + 12 <= cdOffset &&
        view.getUint32(dataEnd, true) === crc &&
        view.getUint32(dataEnd + 4, true) === compressedSize &&
        view.getUint32(dataEnd + 8, true) === uncompressedSize;
      if (!hasSignedDescriptor && !hasBareDescriptor) {
        return fail('invalid-docx', 'Word document ZIP data descriptor is invalid.');
      }
    } else if (
      view.getUint32(localHeaderOffset + 14, true) !== crc ||
      view.getUint32(localHeaderOffset + 18, true) !== compressedSize ||
      view.getUint32(localHeaderOffset + 22, true) !== uncompressedSize
    ) {
      return fail('invalid-docx', 'Word document ZIP local header metadata does not match central directory.');
    }

    if (name === DOCUMENT_XML_PATH) {
      documentEntry = {
        dataStart,
        compressedSize,
        uncompressedSize,
        crc,
        method,
      };
    }

    cursor = nextCursor;
  }

  if (cursor !== eocdOffset) {
    return fail('invalid-docx', 'Word document ZIP central directory has trailing bytes.');
  }
  if (!documentEntry) {
    return fail('invalid-docx', 'Word document is missing word/document.xml.');
  }
  if (documentEntry.uncompressedSize > maxXmlBytes) {
    return fail(
      'too-large',
      maxXmlBytes < MAX_DOCX_XML_BYTES
        ? 'Word document XML exceeds the remaining uncompressed size limit.'
        : 'Word document XML exceeds the 8 MiB uncompressed size limit.'
    );
  }

  return { ok: true, entry: documentEntry };
}

async function inflateBounded(
  compressed: Uint8Array,
  expectedBytes: number,
  maxXmlBytes: number
): Promise<{ ok: true; data: Uint8Array } | { ok: false; reason: DocxErrorReason; error: string }> {
  // Feed small compressed slices so a high-ratio zip bomb cannot expand gigabytes before backpressure fires.
  let offset = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= compressed.length) {
        controller.close();
        return;
      }
      const next = Math.min(offset + INFLATE_FEED_CHUNK_BYTES, compressed.length);
      controller.enqueue(new Uint8Array(compressed.subarray(offset, next)));
      offset = next;
    },
  });

  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxXmlBytes) {
        await reader.cancel().catch(() => undefined);
        return fail(
          'too-large',
          maxXmlBytes < MAX_DOCX_XML_BYTES
            ? 'Word document XML exceeds the remaining uncompressed size limit.'
            : 'Word document XML exceeds the 8 MiB uncompressed size limit.'
        );
      }
      if (totalBytes > expectedBytes) {
        await reader.cancel().catch(() => undefined);
        return fail('invalid-docx', 'Word document XML size does not match its ZIP header.');
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return fail('invalid-docx', 'Word document ZIP stream could not be decompressed.');
  } finally {
    reader.releaseLock();
  }

  const output = new Uint8Array(totalBytes);
  let writeOffset = 0;
  for (const chunk of chunks) {
    output.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  return { ok: true, data: output };
}

/** Extracts and verifies `word/document.xml` from a `.docx` ZIP buffer using Web Streams only. */
export async function readDocxDocumentXml(
  bytes: Uint8Array,
  options?: DocxReadOptions
): Promise<DocxZipReadResult> {
  const maxXmlBytes =
    options?.maxXmlBytes === undefined
      ? MAX_DOCX_XML_BYTES
      : Number.isFinite(options.maxXmlBytes)
        ? Math.max(0, Math.min(MAX_DOCX_XML_BYTES, Math.floor(options.maxXmlBytes)))
        : MAX_DOCX_XML_BYTES;

  const located = locateDocumentEntry(bytes, maxXmlBytes);
  if (!located.ok) return located;

  const { entry } = located;
  const payload = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);

  let xmlBytes: Uint8Array;
  if (entry.method === METHOD_STORE) {
    xmlBytes = payload;
  } else {
    const inflated = await inflateBounded(payload, entry.uncompressedSize, maxXmlBytes);
    if (!inflated.ok) return inflated;
    xmlBytes = inflated.data;
  }

  if (xmlBytes.byteLength !== entry.uncompressedSize || crc32(xmlBytes) !== entry.crc) {
    return fail('invalid-docx', 'Word document XML failed ZIP integrity verification.');
  }

  const xml = decodeUtf8Strict(xmlBytes);
  if (xml === null) {
    return fail('invalid-docx', 'Word document XML is not valid UTF-8.');
  }

  return { ok: true, xml, xmlByteLength: xmlBytes.byteLength };
}
