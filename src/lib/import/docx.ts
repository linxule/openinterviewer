import {
  hasOle2Magic,
  hasZipMagic,
  MAX_DOCX_BYTES,
  MAX_DOCX_XML_BYTES,
  readDocxDocumentXml,
  type DocxErrorReason,
  type DocxReadOptions,
} from './docxZip.ts';
import { extractDocxXml } from './docxXml.ts';
import type { ParseTranscriptResult } from './parseTranscript.ts';

export { hasOle2Magic, hasZipMagic, MAX_DOCX_BYTES, MAX_DOCX_XML_BYTES, type DocxReadOptions };

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type ExtractDocxTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: DocxErrorReason; error: string };

export type ExtractDocxTranscriptResult =
  | { ok: true; text: string; parsed: ParseTranscriptResult; xmlByteLength: number }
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
 * Extracts speaker-ready plain text and authoritative parsed transcript turns from
 * a Word `.docx` buffer using only standard Web Streams (`DecompressionStream('deflate-raw')`)
 * and strict UTF-8 decoding.
 */
export async function extractDocxTranscript(
  bytes: Uint8Array,
  options?: DocxReadOptions
): Promise<ExtractDocxTranscriptResult> {
  const zipResult = await readDocxDocumentXml(bytes, options);
  if (!zipResult.ok) return zipResult;
  const extracted = extractDocxXml(zipResult.xml);
  if (!extracted.ok) return extracted;
  return {
    ok: true,
    text: extracted.text,
    parsed: extracted.parsed,
    xmlByteLength: zipResult.xmlByteLength,
  };
}

/**
 * Extracts speaker-ready transcript text from a Word `.docx` buffer using only
 * standard Web Streams (`DecompressionStream('deflate-raw')`) and strict UTF-8 decoding.
 */
export async function extractDocxText(
  bytes: Uint8Array,
  options?: DocxReadOptions
): Promise<ExtractDocxTextResult> {
  const result = await extractDocxTranscript(bytes, options);
  return result.ok ? { ok: true, text: result.text } : result;
}

/**
 * Extracts text from a `.docx` buffer and parses speaker-attributed turns,
 * preserving authoritative table speaker boundaries and recording offsets.
 */
export async function parseDocxTranscript(
  bytes: Uint8Array,
  options?: DocxReadOptions
): Promise<ParseTranscriptResult> {
  const result = await extractDocxTranscript(bytes, options);
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason === 'empty' ? 'empty' : 'invalid-format',
      error: result.error,
    };
  }
  return result.parsed;
}
