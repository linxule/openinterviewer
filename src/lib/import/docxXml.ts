import {
  parseTranscriptSource,
  type ParseTranscriptResult,
  type TranscriptSegment,
} from './parseTranscript.ts';
import { formatRecordingOffset, parseRecordingTimestampMs } from './timestamps.ts';

export type DocxXmlExtractResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'empty' | 'invalid-docx'; error: string };

export type DocxXmlTranscriptResult =
  | { ok: true; text: string; parsed: ParseTranscriptResult }
  | { ok: false; reason: 'empty' | 'invalid-docx'; error: string };

const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

const MARKUP_COMPAT_NAMESPACE = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

const SKIP_WORD_ELEMENTS = new Set([
  'del',
  'moveFrom',
  'instrText',
  'delInstrText',
  'delText',
  'drawing',
  'pict',
  'object',
]);

const MAX_XML_DEPTH = 128;
const MAX_XML_ELEMENTS = 500_000;
const MAX_XML_NS_DECLARATIONS = 4_096;

const XML_NAME_PATTERN = '[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?';
const OPEN_TAG_RE = new RegExp(`^<(${XML_NAME_PATTERN})`);
const CLOSE_TAG_RE = new RegExp(`^</(${XML_NAME_PATTERN})\\s*>$`);
const ATTR_RE = new RegExp(`\\s+(${XML_NAME_PATTERN})\\s*=\\s*("[^"<]*"|'[^'<]*')`, 'y');

const ILLEGAL_XML_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const DOCTYPE_OR_ENTITY_RE = /<!(?:doctype|entity)\b/i;

const BUILTIN_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const TIMESTAMP_HEADER_LABELS = new Set([
  'time',
  'timestamp',
  'timecode',
  'time code',
  'start',
  'start time',
  'offset',
  '时间',
  '时间戳',
  '时刻',
  '开始时间',
  '時間',
  'タイムスタンプ',
  '시간',
]);

const SPEAKER_HEADER_LABELS = new Set([
  'speaker',
  'name',
  'role',
  'participant',
  'person',
  'who',
  '说话人',
  '发言人',
  '讲话人',
  '角色',
  '受访者',
  '話者',
  '화자',
]);

const UTTERANCE_HEADER_LABELS = new Set([
  'transcript',
  'transcription',
  'dialogue',
  'dialog',
  'text',
  'utterance',
  'content',
  'quote',
  'speech',
  'response',
  'statement',
  'words',
  'turn',
  'message',
  '内容',
  '文本',
  '转录',
  '转写',
  '对话',
  '发言',
  '话语',
  '発言',
  'テキスト',
  '내용',
  '발화',
]);

interface NamespaceScope {
  parent: NamespaceScope | null;
  bindings: ReadonlyMap<string, string>;
}

interface DocxTableCell {
  paragraphs: string[];
  gridSpan: number;
}

type DocxBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'blank' }
  | { kind: 'table'; rows: DocxTableCell[][] };

type DocxTableEntry =
  | { kind: 'turn'; speaker: string; text: string; timestamp: string | null; offsetMs: number | null }
  | { kind: 'text'; text: string };

interface XmlFrame {
  qname: string;
  local: string;
  isWord: boolean;
  ns: NamespaceScope;
  entersSkip: boolean;
}

function lookupNamespace(scope: NamespaceScope, prefix: string): string | undefined {
  for (let current: NamespaceScope | null = scope; current !== null; current = current.parent) {
    const uri = current.bindings.get(prefix);
    if (uri !== undefined) return uri;
  }
  return undefined;
}

function invalid(error: string): { ok: false; reason: 'invalid-docx'; error: string } {
  return { ok: false, reason: 'invalid-docx', error };
}

function isValidXmlCodePoint(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function decodeXmlEntities(raw: string): string | null {
  if (!raw.includes('&')) return raw;

  let out = '';
  let cursor = 0;

  while (cursor < raw.length) {
    const amp = raw.indexOf('&', cursor);
    if (amp < 0) {
      out += raw.slice(cursor);
      break;
    }
    out += raw.slice(cursor, amp);

    const semi = raw.indexOf(';', amp + 1);
    if (semi < 0) return null;

    const token = raw.slice(amp + 1, semi);
    if (Object.prototype.hasOwnProperty.call(BUILTIN_ENTITIES, token)) {
      out += BUILTIN_ENTITIES[token];
    } else if (token.startsWith('#x')) {
      const hex = token.slice(2);
      if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
      const trimmedHex = hex.replace(/^0+/, '') || '0';
      if (trimmedHex.length > 6) return null;
      const code = Number.parseInt(trimmedHex, 16);
      if (!isValidXmlCodePoint(code)) return null;
      out += String.fromCodePoint(code);
    } else if (token.startsWith('#')) {
      const dec = token.slice(1);
      if (!/^\d+$/.test(dec)) return null;
      const trimmedDec = dec.replace(/^0+/, '') || '0';
      if (trimmedDec.length > 7) return null;
      const code = Number.parseInt(trimmedDec, 10);
      if (!isValidXmlCodePoint(code)) return null;
      out += String.fromCodePoint(code);
    } else {
      return null;
    }

    cursor = semi + 1;
  }

  return out;
}

function findTagEnd(xml: string, start: number): number {
  let quote = '';
  for (let i = start + 1; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote) {
      if (ch === '<') return -1;
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '<') {
      return -1;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function cleanParagraphText(chunks: readonly string[]): string {
  // Word converts double spaces into space + NBSP; normalize NBSP so speaker/timestamp spacing matches plain text.
  const raw = chunks.join('').replace(/\u00A0/g, ' ');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function joinCellSingleLine(paragraphs: readonly string[]): string {
  return paragraphs.join(' ').replace(/\s+/g, ' ').trim();
}

function stripTrailingColons(value: string): string {
  let end = value.length;
  while (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code !== 0x3a && code !== 0xff1a) break;
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function normalizeHeaderCell(paragraphs: readonly string[]): string {
  return stripTrailingColons(joinCellSingleLine(paragraphs)).trim().toLowerCase();
}

function formatFractionalOffset(offsetMs: number): string {
  const totalSeconds = Math.floor(offsetMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const millis = offsetMs % 1000;
  const h = String(hours).padStart(2, '0');
  const m = String(minutes).padStart(2, '0');
  const s = String(seconds).padStart(2, '0');
  return millis > 0 ? `${h}:${m}:${s}.${String(millis).padStart(3, '0')}` : `${h}:${m}:${s}`;
}

function parseTableTimestamp(raw: string): { label: string; offsetMs: number } | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('(') && trimmed.endsWith(')'))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return null;
  const offsetMs = parseRecordingTimestampMs(trimmed);
  if (offsetMs === null) return null;
  if (/^\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?$/.test(trimmed)) {
    return { label: trimmed, offsetMs };
  }
  const msFrac = /^(\d{1,2}):(\d{2})([.,]\d{1,3})$/.exec(trimmed);
  if (msFrac) {
    const mins = Number(msFrac[1]);
    if (mins <= 59) {
      return { label: `00:${msFrac[1].padStart(2, '0')}:${msFrac[2]}${msFrac[3]}`, offsetMs };
    }
    return { label: formatFractionalOffset(offsetMs), offsetMs };
  }
  return {
    label: offsetMs % 1000 > 0 ? formatFractionalOffset(offsetMs) : formatRecordingOffset(offsetMs),
    offsetMs,
  };
}

function normalizeTableSpeaker(raw: string): string | null {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  const cleaned = stripTrailingColons(collapsed).trim();
  if (cleaned.length === 0 || cleaned.length > 60) return null;
  if (/^[-*+][ \t]/.test(cleaned) || /^#{1,6}[ \t]/.test(cleaned)) return null;
  if (/^\d+(?::\d+)*$/.test(cleaned)) return null;
  if (/^(?:https?|ftp|mailto|file|data)$/i.test(cleaned)) return null;
  if (/[!?。？！;；,，"`<>\\/]/.test(cleaned)) return null;
  if (cleaned.split(/\s+/).length > 5) return null;
  return cleaned;
}

function isTranscriptTableHeaderRow(row: readonly DocxTableCell[]): boolean {
  if (row.length === 2 && row[0].gridSpan === 1) {
    const h0 = normalizeHeaderCell(row[0].paragraphs);
    const h1 = normalizeHeaderCell(row[1].paragraphs);
    return (
      (SPEAKER_HEADER_LABELS.has(h0) || TIMESTAMP_HEADER_LABELS.has(h0)) &&
      UTTERANCE_HEADER_LABELS.has(h1)
    );
  }
  if (row.length === 3 && row[0].gridSpan === 1 && row[1].gridSpan === 1) {
    const h0 = normalizeHeaderCell(row[0].paragraphs);
    const h1 = normalizeHeaderCell(row[1].paragraphs);
    const h2 = normalizeHeaderCell(row[2].paragraphs);
    const hasSpeakerAndTime =
      (TIMESTAMP_HEADER_LABELS.has(h0) && SPEAKER_HEADER_LABELS.has(h1)) ||
      (SPEAKER_HEADER_LABELS.has(h0) && TIMESTAMP_HEADER_LABELS.has(h1));
    return hasSpeakerAndTime && UTTERANCE_HEADER_LABELS.has(h2);
  }
  return false;
}

function formatTableBlock(rawRows: readonly DocxTableCell[][]): DocxTableEntry[] {
  const rows = rawRows.filter((row) => row.some((cell) => cell.paragraphs.length > 0));
  if (rows.length === 0) return [];

  let headerIndex = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (isTranscriptTableHeaderRow(rows[i])) {
      headerIndex = i;
      break;
    }
    if (rows[i].length !== 1) break;
  }

  const startIndex = headerIndex >= 0 ? headerIndex + 1 : 0;
  const emitted: Array<{ entry: DocxTableEntry; banner: boolean }> = [];
  let lastSpeaker: string | null = null;
  let hasStructuredTurns = headerIndex >= 0;

  const pushEntry = (entry: DocxTableEntry, banner = false): void => {
    if (entry.kind === 'turn') hasStructuredTurns = true;
    emitted.push({ entry, banner });
  };

  const appendContinuation = (lines: readonly string[]): void => {
    const joined = lines.join('\n');
    const prev = emitted[emitted.length - 1]?.entry;
    if (prev) {
      prev.text = `${prev.text}\n${joined}`;
    } else if (lastSpeaker !== null) {
      pushEntry({ kind: 'turn', speaker: lastSpeaker, text: joined, timestamp: null, offsetMs: null });
    } else {
      pushEntry({ kind: 'text', text: joined });
    }
  };

  for (let i = startIndex; i < rows.length; i += 1) {
    const cells = rows[i];

    if (cells.length === 1 && cells[0].gridSpan >= 2) {
      const text = cells[0].paragraphs.join('\n');
      if (text.length > 0) pushEntry({ kind: 'text', text }, true);
      continue;
    }

    if (cells.length === 2 && cells[0].gridSpan === 1) {
      const c0 = joinCellSingleLine(cells[0].paragraphs);
      const c1Paras = cells[1].paragraphs;

      if (c1Paras.length === 0) {
        if (c0.length > 0) pushEntry({ kind: 'text', text: c0 });
        continue;
      }

      const ts0 = parseTableTimestamp(c0);
      if (ts0 !== null) {
        pushEntry({ kind: 'text', text: `[${ts0.label}] ${c1Paras.join('\n')}` });
        continue;
      }

      const speaker = normalizeTableSpeaker(c0);
      if (speaker !== null) {
        lastSpeaker = speaker;
        pushEntry({ kind: 'turn', speaker, text: c1Paras.join('\n'), timestamp: null, offsetMs: null });
        continue;
      }

      if (c0.length === 0 && lastSpeaker !== null) {
        appendContinuation(c1Paras);
        continue;
      }

      pushEntry({
        kind: 'text',
        text: [c0, c1Paras.join('\n')].filter((part) => part.length > 0).join('\n'),
      });
      continue;
    }

    if (cells.length === 3 && cells[0].gridSpan === 1 && cells[1].gridSpan === 1) {
      const c0 = joinCellSingleLine(cells[0].paragraphs);
      const c1 = joinCellSingleLine(cells[1].paragraphs);
      const c2Paras = cells[2].paragraphs;

      if (c2Paras.length === 0) {
        const fallback = [c0, c1].filter((part) => part.length > 0).join('\t');
        if (fallback.length > 0) pushEntry({ kind: 'text', text: fallback });
        continue;
      }

      const ts0 = parseTableTimestamp(c0);
      const ts1 = parseTableTimestamp(c1);
      const sp0 = ts0 === null ? normalizeTableSpeaker(c0) : null;
      const sp1 = ts1 === null ? normalizeTableSpeaker(c1) : null;
      const utterance = c2Paras.join('\n');

      if (ts0 !== null && sp1 !== null) {
        lastSpeaker = sp1;
        pushEntry({ kind: 'turn', speaker: sp1, text: utterance, timestamp: ts0.label, offsetMs: ts0.offsetMs });
        continue;
      }
      if (sp0 !== null && ts1 !== null) {
        lastSpeaker = sp0;
        pushEntry({ kind: 'turn', speaker: sp0, text: utterance, timestamp: ts1.label, offsetMs: ts1.offsetMs });
        continue;
      }
      if (ts0 !== null && c1.length === 0 && lastSpeaker !== null) {
        pushEntry({ kind: 'turn', speaker: lastSpeaker, text: utterance, timestamp: ts0.label, offsetMs: ts0.offsetMs });
        continue;
      }
      if (ts1 !== null && c0.length === 0 && lastSpeaker !== null) {
        pushEntry({ kind: 'turn', speaker: lastSpeaker, text: utterance, timestamp: ts1.label, offsetMs: ts1.offsetMs });
        continue;
      }
      if (c0.length === 0 && sp1 !== null) {
        lastSpeaker = sp1;
        pushEntry({ kind: 'turn', speaker: sp1, text: utterance, timestamp: null, offsetMs: null });
        continue;
      }
      if (sp0 !== null && c1.length === 0) {
        lastSpeaker = sp0;
        pushEntry({ kind: 'turn', speaker: sp0, text: utterance, timestamp: null, offsetMs: null });
        continue;
      }
      if (c0.length === 0 && c1.length === 0 && lastSpeaker !== null) {
        appendContinuation(c2Paras);
        continue;
      }

      pushEntry({
        kind: 'text',
        text: [c0, c1, utterance].filter((part) => part.length > 0).join('\n'),
      });
      continue;
    }

    const flat = cells
      .map((cell) => cell.paragraphs.join('\n'))
      .filter((part) => part.length > 0)
      .join('\n');
    if (flat.length > 0) {
      pushEntry({ kind: 'text', text: flat }, cells.some((cell) => cell.gridSpan >= 2));
    }
  }

  return emitted
    .filter((item) => !(hasStructuredTurns && item.banner))
    .map((item) => item.entry);
}

function formatEntryText(entry: DocxTableEntry): string {
  if (entry.kind === 'text') return entry.text;
  return entry.timestamp !== null
    ? `[${entry.timestamp}] ${entry.speaker}: ${entry.text}`
    : `${entry.speaker}: ${entry.text}`;
}

function blocksToTranscript(blocks: readonly DocxBlock[]): { text: string; items: DocxTableEntry[] } {
  let out = '';
  let lastKind: 'none' | 'paragraph' | 'blank' | 'table' = 'none';
  const items: DocxTableEntry[] = [];

  const appendTextItem = (text: string, sep: '\n' | '\n\n'): void => {
    const prev = items[items.length - 1];
    if (prev && prev.kind === 'text') {
      prev.text += `${sep}${text}`;
    } else {
      items.push({ kind: 'text', text });
    }
  };

  for (const block of blocks) {
    if (block.kind === 'blank') {
      if (lastKind === 'paragraph') lastKind = 'blank';
      continue;
    }

    if (block.kind === 'paragraph') {
      if (out.length === 0) {
        out = block.text;
      } else if (lastKind === 'paragraph') {
        out += `\n${block.text}`;
      } else {
        out += `\n\n${block.text}`;
      }
      appendTextItem(block.text, lastKind === 'paragraph' ? '\n' : '\n\n');
      lastKind = 'paragraph';
      continue;
    }

    const tableEntries = formatTableBlock(block.rows);
    if (tableEntries.length === 0) continue;
    const tableText = tableEntries.map(formatEntryText).join('\n\n');
    out = out.length === 0 ? tableText : `${out}\n\n${tableText}`;
    for (const entry of tableEntries) {
      if (entry.kind === 'turn') {
        items.push(entry);
      } else {
        appendTextItem(entry.text, '\n\n');
      }
    }
    lastKind = 'table';
  }

  return { text: out.trim(), items };
}

function buildParsedTranscript(text: string, items: readonly DocxTableEntry[]): ParseTranscriptResult {
  const hasAuthoritativeTurns = items.some((item) => item.kind === 'turn');
  if (!hasAuthoritativeTurns) {
    return parseTranscriptSource(text);
  }

  const segments: TranscriptSegment[] = [];
  for (const item of items) {
    if (item.kind === 'turn') {
      segments.push({
        speaker: item.speaker,
        text: item.text,
        timestamp: item.timestamp,
        offsetMs: item.offsetMs,
      });
      continue;
    }
    const chunkParsed = parseTranscriptSource(item.text);
    if (chunkParsed.ok) {
      for (const seg of chunkParsed.segments) {
        segments.push(seg);
      }
    }
  }

  if (segments.length === 0) {
    return parseTranscriptSource(text);
  }

  const speakers: string[] = [];
  const seen = new Set<string>();
  for (const seg of segments) {
    if (!seen.has(seg.speaker)) {
      seen.add(seg.speaker);
      speakers.push(seg.speaker);
    }
  }

  return {
    ok: true,
    format: 'markdown',
    speakers,
    segments,
    sourceLabel: null,
  };
}

/**
 * Extracts speaker-ready plain text and authoritative parsed transcript turns from
 * WordprocessingML `word/document.xml`, excluding Track Changes deletions (including
 * deleted table rows), field instructions, and `<mc:Fallback>`, while preserving
 * 2- and 3-column transcript table speaker and timestamp boundaries.
 */
export function extractDocxXml(rawXml: string): DocxXmlTranscriptResult {
  const xml = rawXml.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (xml.trim().length === 0) {
    return { ok: false, reason: 'empty', error: 'Word document XML is empty.' };
  }
  if (ILLEGAL_XML_CHAR_RE.test(xml)) {
    return invalid('Word document XML contains illegal control characters.');
  }
  if (DOCTYPE_OR_ENTITY_RE.test(xml)) {
    return invalid('Word document XML must not contain DOCTYPE or ENTITY declarations.');
  }

  const rootNs: NamespaceScope = {
    parent: null,
    bindings: new Map([['xml', XML_NAMESPACE]]),
  };
  const stack: XmlFrame[] = [];
  const blocks: DocxBlock[] = [];
  const paragraphStack: string[][] = [];

  let position = 0;
  let elementCount = 0;
  let nsDeclarationCount = 0;
  let rootCount = 0;
  let bodyCount = 0;
  let inBody = false;
  let skipDepth = 0;

  let tableDepth = 0;
  let currentTableRows: DocxTableCell[][] | null = null;
  let currentRowCells: DocxTableCell[] | null = null;
  let currentRowDeleted = false;
  let currentCellParas: string[] | null = null;
  let currentCellGridSpan = 1;

  const appendToParagraph = (text: string): void => {
    if (skipDepth > 0 || !inBody || paragraphStack.length === 0) return;
    paragraphStack[paragraphStack.length - 1].push(text);
  };

  const closeFrame = (): void => {
    const frame = stack.pop();
    if (!frame) return;

    if (frame.entersSkip) {
      skipDepth -= 1;
      return;
    }

    if (skipDepth > 0) return;

    if (frame.isWord && frame.local === 'body' && stack.length === 1) {
      inBody = false;
      return;
    }

    if (!inBody || !frame.isWord) return;

    if (frame.local === 'p') {
      const chunks = paragraphStack.pop();
      if (!chunks) return;
      const cleaned = cleanParagraphText(chunks);
      if (currentCellParas !== null) {
        if (cleaned.length > 0) currentCellParas.push(cleaned);
      } else if (tableDepth === 0) {
        blocks.push(cleaned.length > 0 ? { kind: 'paragraph', text: cleaned } : { kind: 'blank' });
      }
      return;
    }

    if (frame.local === 'tc') {
      if (tableDepth === 1 && currentRowCells !== null && currentCellParas !== null) {
        currentRowCells.push({ paragraphs: currentCellParas, gridSpan: currentCellGridSpan });
        currentCellParas = null;
        currentCellGridSpan = 1;
      }
      return;
    }

    if (frame.local === 'tr') {
      if (tableDepth === 1 && currentTableRows !== null && currentRowCells !== null) {
        if (!currentRowDeleted && currentRowCells.length > 0) {
          currentTableRows.push(currentRowCells);
        }
        currentRowCells = null;
        currentRowDeleted = false;
      }
      return;
    }

    if (frame.local === 'tbl') {
      if (tableDepth === 1 && currentTableRows !== null) {
        if (currentTableRows.length > 0) {
          blocks.push({ kind: 'table', rows: currentTableRows });
        }
        currentTableRows = null;
      }
      tableDepth -= 1;
    }
  };

  while (position < xml.length) {
    if (xml[position] !== '<') {
      const nextTag = xml.indexOf('<', position);
      const end = nextTag < 0 ? xml.length : nextTag;
      const rawText = xml.slice(position, end);
      if (rawText.includes(']]>')) {
        return invalid('Word document XML contains an unexpected CDATA terminator.');
      }
      const decoded = decodeXmlEntities(rawText);
      if (decoded === null) {
        return invalid('Word document XML contains an invalid or unsupported entity reference.');
      }
      if (stack.length === 0) {
        if (decoded.trim().length > 0) {
          return invalid('Word document XML contains unexpected text outside the root element.');
        }
      } else {
        const parent = stack[stack.length - 1];
        if (parent.isWord && parent.local === 't') {
          appendToParagraph(decoded);
        }
      }
      position = end;
      continue;
    }

    if (xml.startsWith('<!--', position)) {
      const commentEnd = xml.indexOf('-->', position + 4);
      if (commentEnd < 0) return invalid('Word document XML contains an unclosed comment.');
      const commentBody = xml.slice(position + 4, commentEnd);
      if (commentBody.includes('--') || commentBody.endsWith('-')) {
        return invalid('Word document XML contains a malformed comment.');
      }
      position = commentEnd + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', position)) {
      const cdataEnd = xml.indexOf(']]>', position + 9);
      if (cdataEnd < 0) return invalid('Word document XML contains an unclosed CDATA section.');
      const parent = stack[stack.length - 1];
      if (parent?.isWord && parent.local === 't') {
        appendToParagraph(xml.slice(position + 9, cdataEnd));
      }
      position = cdataEnd + 3;
      continue;
    }

    if (xml.startsWith('<?xml', position) && position === 0) {
      const declEnd = xml.indexOf('?>', position + 5);
      if (declEnd < 0) return invalid('Word document XML declaration is unclosed.');
      const decl = xml.slice(position, declEnd + 2);
      if (
        !/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>$/i.test(
          decl
        )
      ) {
        return invalid('Word document XML declaration is unsupported.');
      }
      position = declEnd + 2;
      continue;
    }

    if (xml.startsWith('<!', position) || xml.startsWith('<?', position)) {
      return invalid('Word document XML contains an unsupported directive or processing instruction.');
    }

    const tagEnd = findTagEnd(xml, position);
    if (tagEnd < 0) {
      return invalid('Word document XML contains a malformed or unclosed tag.');
    }

    const token = xml.slice(position, tagEnd + 1);
    position = tagEnd + 1;

    elementCount += 1;
    if (elementCount > MAX_XML_ELEMENTS) {
      return invalid('Word document XML exceeds the maximum element limit.');
    }

    if (token.startsWith('</')) {
      const closeMatch = CLOSE_TAG_RE.exec(token);
      if (!closeMatch || stack.length === 0 || stack[stack.length - 1].qname !== closeMatch[1]) {
        return invalid('Word document XML has mismatched closing tags.');
      }
      closeFrame();
      continue;
    }

    const openMatch = OPEN_TAG_RE.exec(token);
    if (!openMatch) {
      return invalid('Word document XML contains an invalid opening tag.');
    }

    const qname = openMatch[1];
    let cursor = openMatch[0].length;
    const seenAttrs = new Set<string>();
    const parentNs = stack.length > 0 ? stack[stack.length - 1].ns : rootNs;
    let localBindings: Map<string, string> | null = null;
    const attrEntries: Array<{ name: string; value: string }> = [];

    while (cursor < token.length) {
      ATTR_RE.lastIndex = cursor;
      const attrMatch = ATTR_RE.exec(token);
      if (!attrMatch) break;

      const attrName = attrMatch[1];
      if (seenAttrs.has(attrName)) {
        return invalid('Word document XML contains duplicate attributes.');
      }
      seenAttrs.add(attrName);

      const attrValue = decodeXmlEntities(attrMatch[2].slice(1, -1));
      if (attrValue === null) {
        return invalid('Word document XML attribute contains an invalid entity reference.');
      }

      if (attrName === 'xmlns') {
        nsDeclarationCount += 1;
        if (nsDeclarationCount > MAX_XML_NS_DECLARATIONS) {
          return invalid('Word document XML exceeds the maximum namespace declaration limit.');
        }
        if (localBindings === null) localBindings = new Map();
        localBindings.set('', attrValue);
      } else if (attrName.startsWith('xmlns:')) {
        const prefix = attrName.slice(6);
        if (prefix === 'xmlns' || !attrValue || (prefix === 'xml' && attrValue !== XML_NAMESPACE)) {
          return invalid('Word document XML contains an invalid namespace declaration.');
        }
        nsDeclarationCount += 1;
        if (nsDeclarationCount > MAX_XML_NS_DECLARATIONS) {
          return invalid('Word document XML exceeds the maximum namespace declaration limit.');
        }
        if (localBindings === null) localBindings = new Map();
        localBindings.set(prefix, attrValue);
      } else {
        attrEntries.push({ name: attrName, value: attrValue });
      }

      cursor = ATTR_RE.lastIndex;
    }

    const tail = token.slice(cursor);
    if (!/^\s*\/?>$/.test(tail)) {
      return invalid('Word document XML contains malformed tag attributes.');
    }
    const selfClosing = tail.endsWith('/>');
    const activeNs: NamespaceScope =
      localBindings === null ? parentNs : { parent: parentNs, bindings: localBindings };

    const colonIndex = qname.indexOf(':');
    const prefix = colonIndex >= 0 ? qname.slice(0, colonIndex) : '';
    const local = colonIndex >= 0 ? qname.slice(colonIndex + 1) : qname;
    if (prefix && lookupNamespace(activeNs, prefix) === undefined) {
      return invalid('Word document XML references an undeclared namespace prefix.');
    }

    if (attrEntries.length > 0) {
      const expandedAttrs = new Set<string>();
      for (const { name: key } of attrEntries) {
        const keyColon = key.indexOf(':');
        const keyPrefix = keyColon >= 0 ? key.slice(0, keyColon) : '';
        const keyLocal = keyColon >= 0 ? key.slice(keyColon + 1) : key;
        const keyNs = keyPrefix ? lookupNamespace(activeNs, keyPrefix) : '';
        if (keyPrefix && keyNs === undefined) {
          return invalid('Word document XML attribute references an undeclared namespace prefix.');
        }
        const expanded = `${keyNs ?? ''}#${keyLocal}`;
        if (expandedAttrs.has(expanded)) {
          return invalid('Word document XML contains duplicate namespace-expanded attributes.');
        }
        expandedAttrs.add(expanded);
      }
    }

    const namespaceUri = lookupNamespace(activeNs, prefix) ?? '';
    const isWord = WORD_NAMESPACES.has(namespaceUri);
    const isMc = namespaceUri === MARKUP_COMPAT_NAMESPACE;

    if (stack.length === 0) {
      rootCount += 1;
      if (rootCount !== 1 || !isWord || local !== 'document') {
        return invalid('Word document XML root element must be a WordprocessingML document.');
      }
    }

    const parentFrame = stack.length > 0 ? stack[stack.length - 1] : null;
    if (
      skipDepth === 0 &&
      isWord &&
      local === 'del' &&
      tableDepth === 1 &&
      currentRowCells !== null &&
      parentFrame !== null &&
      parentFrame.isWord &&
      parentFrame.local === 'trPr'
    ) {
      currentRowDeleted = true;
    }

    const entersSkip = (isWord && SKIP_WORD_ELEMENTS.has(local)) || (isMc && local === 'Fallback');
    if (entersSkip) {
      skipDepth += 1;
    } else if (skipDepth === 0) {
      if (isWord && local === 'body' && stack.length === 1) {
        bodyCount += 1;
        if (bodyCount !== 1) {
          return invalid('Word document XML must contain a single body element.');
        }
        inBody = true;
      } else if (inBody && isWord) {
        if (local === 'tbl') {
          tableDepth += 1;
          if (tableDepth === 1) {
            currentTableRows = [];
          }
        } else if (local === 'tr') {
          if (tableDepth === 1 && currentTableRows !== null) {
            currentRowCells = [];
            currentRowDeleted = false;
          }
        } else if (local === 'tc') {
          if (tableDepth === 1 && currentRowCells !== null) {
            currentCellParas = [];
            currentCellGridSpan = 1;
          }
        } else if (
          local === 'gridSpan' &&
          tableDepth === 1 &&
          currentCellParas !== null &&
          parentFrame !== null &&
          parentFrame.isWord &&
          parentFrame.local === 'tcPr'
        ) {
          for (const attr of attrEntries) {
            const attrColon = attr.name.indexOf(':');
            const attrPrefix = attrColon >= 0 ? attr.name.slice(0, attrColon) : '';
            const attrLocal = attrColon >= 0 ? attr.name.slice(attrColon + 1) : attr.name;
            const attrNs = attrPrefix ? lookupNamespace(activeNs, attrPrefix) ?? '' : '';
            if (attrLocal === 'val' && (attrPrefix === '' || WORD_NAMESPACES.has(attrNs))) {
              const parsedSpan = Number.parseInt(attr.value.trim(), 10);
              if (Number.isSafeInteger(parsedSpan) && parsedSpan >= 1) {
                currentCellGridSpan = Math.min(parsedSpan, 64);
              }
            }
          }
        } else if (local === 'p') {
          paragraphStack.push([]);
        } else if (local === 'tab') {
          appendToParagraph('\t');
        } else if (local === 'br' || local === 'cr') {
          appendToParagraph('\n');
        } else if (local === 'noBreakHyphen') {
          appendToParagraph('-');
        }
      }
    }

    stack.push({ qname, local, isWord, ns: activeNs, entersSkip });
    if (stack.length > MAX_XML_DEPTH) {
      return invalid('Word document XML exceeds the maximum nesting depth.');
    }

    if (selfClosing) {
      closeFrame();
    }
  }

  if (stack.length !== 0 || rootCount !== 1 || bodyCount !== 1) {
    return invalid('Word document XML is incomplete or missing a document body.');
  }

  const { text, items } = blocksToTranscript(blocks);
  if (text.length === 0) {
    return { ok: false, reason: 'empty', error: 'Word document contains no readable text.' };
  }

  return { ok: true, text, parsed: buildParsedTranscript(text, items) };
}

/**
 * Extracts speaker-ready plain text from WordprocessingML `word/document.xml`.
 */
export function extractDocxXmlText(rawXml: string): DocxXmlExtractResult {
  const extracted = extractDocxXml(rawXml);
  return extracted.ok ? { ok: true, text: extracted.text } : extracted;
}
