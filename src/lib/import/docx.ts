import {
  hasZipMagic,
  MAX_DOCX_BYTES,
  MAX_DOCX_XML_BYTES,
  readDocxDocumentXml,
  type DocxErrorReason,
} from './docxZip.ts';
import { extractDocxXmlText } from './docxXml.ts';
import { parseTranscriptSource, type ParseTranscriptResult } from './parseTranscript.ts';

export { hasZipMagic, MAX_DOCX_BYTES, MAX_DOCX_XML_BYTES };

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type ExtractDocxTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: DocxErrorReason; error: string };

/**
 * True when `fileName` has a `.docx` extension (case-insensitive, ignoring bare
 * `.docx` dotfiles without a filename stem).
 */
export function isDocxFileName(fileName: string): boolean {
  const trimmed = fileName.trim();
  const base = trimmed
    .slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
    .toLowerCase();
  return base.length > 5 && base.endsWith('.docx');
}

/**
 * Extracts speaker-ready transcript text from a Word `.docx` buffer using only
 * standard Web Streams (`DecompressionStream('deflate-raw')`) and strict UTF-8 decoding.
 */
export async function extractDocxText(bytes: Uint8Array): Promise<ExtractDocxTextResult> {
  const zipResult = await readDocxDocumentXml(bytes);
  if (!zipResult.ok) return zipResult;
  return extractDocxXmlText(zipResult.xml);
}

/**
 * Extracts text from a `.docx` buffer and parses speaker-attributed turns via
 * `parseTranscriptSource`, preserving recording offsets from timed lines and tables.
 */
export async function parseDocxTranscript(bytes: Uint8Array): Promise<ParseTranscriptResult> {
  const extracted = await extractDocxText(bytes);
  if (!extracted.ok) {
    return {
      ok: false,
      reason: extracted.reason === 'empty' ? 'empty' : 'invalid-format',
      error: extracted.error,
    };
  }
  return parseTranscriptSource(extracted.text);
}
