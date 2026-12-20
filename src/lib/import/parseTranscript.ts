import { MAX_ANSWER_CHARS } from '../conversation/types.ts';
import {
  formatRecordingOffset,
  millisToRecordingOffsetMs,
  parseRecordingTimestampMs,
  secondsToRecordingOffsetMs,
} from './timestamps.ts';

export const TRANSCRIPT_FORMATS = ['vtt', 'srt', 'markdown', 'json', 'jsonl'] as const;
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number];

export const TRANSCRIPT_FILE_EXTENSIONS = [
  '.vtt',
  '.srt',
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonl',
] as const;

export const SPEAKER_ROLES = ['interviewer', 'participant', 'omit'] as const;
export type SpeakerRole = (typeof SPEAKER_ROLES)[number];
export type MappedTurnRole = Exclude<SpeakerRole, 'omit'>;
export type SpeakerMapping = Readonly<Record<string, SpeakerRole>>;

export const MAX_SOURCE_LABEL_CHARS = 500;

export interface TranscriptSegment {
  speaker: string;
  text: string;
  timestamp: string | null;
  offsetMs?: number | null;
}

export interface ParsedTranscript {
  format: TranscriptFormat;
  speakers: string[];
  segments: TranscriptSegment[];
  sourceLabel: string | null;
}

export interface ParseTranscriptOptions {
  formatHint?: TranscriptFormat;
}

export type ParseTranscriptResult =
  | ({ ok: true } & ParsedTranscript)
  | {
      ok: false;
      reason: 'empty' | 'invalid-format' | 'no-turns';
      error: string;
    };

export interface ImportedTurn {
  role: MappedTurnRole;
  text: string;
  offsetMs?: number | null;
}

export interface ImportedSpeakerTurn extends ImportedTurn {
  speaker: string | null;
}

export interface ApplySpeakerMappingOptions {
  mergeAdjacent?: boolean;
  format?: TranscriptFormat;
}

export type ApplySpeakerMappingResult =
  | {
      ok: true;
      turns: ImportedTurn[];
    }
  | {
      ok: false;
      reason: 'unmapped-speaker' | 'turn-too-long' | 'no-participant-turns';
      error: string;
      speaker?: string;
      turnIndex?: number;
    };

export interface MergeImportedSegmentsOptions {
  format?: TranscriptFormat;
}

export type MergeImportedSegmentsResult =
  | {
      ok: true;
      turns: ImportedSpeakerTurn[];
      participantTurns: number;
      totalChars: number;
    }
  | {
      ok: false;
      reason: 'unmapped-speaker' | 'turn-too-long' | 'no-participant-turns';
      error: string;
      speaker?: string;
      turnIndex?: number;
    };

export interface ResolveSpeakerRolesOptions {
  fallbackPositional?: boolean;
}

export type ResolveSpeakerRolesResult =
  | { ok: true; mapping: Record<string, SpeakerRole> }
  | { ok: false; unmappedSpeakers: string[] };

const MAX_SPEAKER_LABEL_CHARS = 200;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]+/g;

const INTERVIEWER_ROLE_RE =
  /^(?:interviewer|researcher|moderator|facilitator|host|question|q|访谈者|访谈员|采访者|主持人|研究员|enquêteur|enquêtrice|intervieweur|intervieweuse|entrevistador|entrevistadora|インタビュアー|질문자|진행자)(?:[\s#_-]*\d+)?$/i;
const PARTICIPANT_ROLE_RE =
  /^(?:participant|respondent|interviewee|guest|informant|answer|a|p|受访者|参与者|被访者|interviewé|interviewée|entrevistado|entrevistada|参加者|回答者|참여자|응답자)(?:[\s#_-]*\d+)?$/i;
const OMIT_ROLE_RE =
  /^(?:system|note|notes|transcriber|narrator|observer)(?:[\s#_-]*\d+)?$/i;

const CUE_TIMING_RE =
  /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})[ \t]*-->[ \t]*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})(?:[ \t]+.*)?$/;

const VOICE_OPEN_TAG_RE = /<v(?:\.[^ \t>]+)*[ \t]+([^>]+)>/gi;

const OTTER_HEADER_RE =
  /^([^[\]*#\n][^\n]*?)(?:[ \t]{2,}|\t)(\d{1,2}:\d{2}(?::\d{2})?)[ \t]*$/;

const TIMESTAMP_PREFIX_RE =
  /^(?:\[(\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?)\]|\((\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?)\)|(\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?)(?:[ \t]+-[ \t]+|[ \t]+))[ \t]*(.+)$/;

const BOLD_INSIDE_COLON_RE = /^\*\*([^*\n]+?)(?::|\uFF1A)\*\*[ \t]*(.*)$/;
const BOLD_OUTSIDE_COLON_RE =
  /^\*\*([^*\n]+?)\*\*[ \t]*(?:(?:\(|\[)(\d{1,2}:\d{2}(?::\d{2})?)(?:\)|\])[ \t]*)?(?::|\uFF1A)[ \t]*(.*)$/;
const BRACKET_SPEAKER_RE = /^\[([^\]\n]+)\][ \t]*(?::|\uFF1A)[ \t]*(.*)$/;
const ASCII_SPEAKER_RE = /^([^:\uFF1A\n]{1,64}):(?:[ \t]+(.*)|$)/;
const CJK_SPEAKER_RE = /^([^:\uFF1A\n]{1,64})\uFF1A[ \t]*(.*)$/;

const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/;
const CJK_DISCOURSE_START_RE =
  /^(?:因为|所以|而且|但是|不过|比如|例如|原因|问题|总结|注意|说明|如下|就是|其实|另外|第一|第二|第三|首先|其次|最后)/;
const CJK_DISCOURSE_END_RE = /(?:是|有|如下)$/;
const NAME_PARTICLES = new Set(['de', 'del', 'der', 'van', 'von', 'la', 'le', 'of', 'and']);

const ROLE_SPEAKER_RE =
  /^(?:interviewer|researcher|moderator|facilitator|host|participant|respondent|interviewee|guest|informant|speaker|transcriber|narrator|observer|system|q|a|p|访谈者|访谈员|采访者|主持人|研究员|受访者|参与者|被访者|enquêteur|enquêtrice|intervieweur|intervieweuse|entrevistador|entrevistadora|interviewé|interviewée|entrevistado|entrevistada|インタビュアー|参加者|回答者|질문자|진행자|참여자|응답자)(?:[\s#_-]*\d+)?$/i;
const SPEAKER_CODE_RE = /^[A-Za-z]{1,4}[-_#]?\d+$/;

const ENGLISH_DISCOURSE_LABELS = new Set([
  'honestly',
  'basically',
  'actually',
  'frankly',
  'seriously',
  'literally',
  'obviously',
  'clearly',
  'apparently',
  'fortunately',
  'unfortunately',
  'personally',
  'ideally',
  'ironically',
  'interestingly',
  'importantly',
  'specifically',
  'especially',
  'essentially',
  'ultimately',
  'finally',
  'first',
  'second',
  'third',
  'firstly',
  'secondly',
  'thirdly',
  'next',
  'lastly',
  'meanwhile',
  'however',
  'moreover',
  'furthermore',
  'nevertheless',
  'nonetheless',
  'therefore',
  'thus',
  'hence',
  'otherwise',
  'instead',
  'besides',
  'overall',
  'anyway',
  'anyways',
  'also',
  'plus',
  'again',
  'example',
  'examples',
  'summary',
  'result',
  'results',
  'reason',
  'reasons',
  'problem',
  'issue',
  'solution',
  'outcome',
  'takeaway',
  'takeaways',
  'conclusion',
  'context',
  'background',
  'caveat',
  'upside',
  'downside',
  'warning',
  'reminder',
  'spoiler',
  'tldr',
]);

const CONTEXTUAL_DISCOURSE_LABELS = new Set(['note', 'notes', 'question', 'answer']);

interface MarkdownSpeakerContext {
  plainCounts: ReadonlyMap<string, number>;
  establishedSpeakers: ReadonlySet<string>;
}

function isRoleOrCodeSpeaker(label: string): boolean {
  return ROLE_SPEAKER_RE.test(label) || SPEAKER_CODE_RE.test(label);
}

function isWellFormedLabelChars(trimmed: string): boolean {
  if (trimmed.length === 0 || trimmed.length > 60) return false;
  if (/^[-*+][ \t]/.test(trimmed) || /^#{1,6}[ \t]/.test(trimmed)) return false;
  if (/^\d+(?::\d+)*$/.test(trimmed)) return false;
  if (/^(?:https?|ftp|mailto|file|data)$/i.test(trimmed)) return false;
  return !/[!?。？！;；,，"`<>\\/]/.test(trimmed);
}

function isSyntacticallyValidSpeaker(trimmed: string): boolean {
  return isWellFormedLabelChars(trimmed) && trimmed.split(/\s+/).length <= 5;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTranscriptFormat(value: unknown): value is TranscriptFormat {
  return typeof value === 'string' && (TRANSCRIPT_FORMATS as readonly string[]).includes(value);
}

function isSpeakerRole(value: unknown): value is SpeakerRole {
  return typeof value === 'string' && (SPEAKER_ROLES as readonly string[]).includes(value);
}

/** Truncates `value` to at most `maxChars` UTF-16 code units without splitting a surrogate pair. */
export function truncateUtf16(value: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (value.length <= maxChars) return value;
  let end = maxChars;
  const last = value.charCodeAt(end - 1);
  const next = value.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return value.slice(0, end);
}

function setSpeakerRole(target: Record<string, SpeakerRole>, speaker: string, role: SpeakerRole): void {
  Object.defineProperty(target, speaker, {
    value: role,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * True when `fileName` has one of `TRANSCRIPT_FILE_EXTENSIONS` (case-insensitive,
 * ignoring dotfiles without a filename stem).
 */
export function isTranscriptFileName(fileName: string): boolean {
  const trimmed = fileName.trim();
  const base = trimmed
    .slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
    .toLowerCase();
  return TRANSCRIPT_FILE_EXTENSIONS.some((ext) => base.length > ext.length && base.endsWith(ext));
}

/**
 * Infers an explicit format hint for structured transcript extensions
 * (`.vtt`, `.srt`, `.jsonl`, `.json`), returning `undefined` for `.md`,
 * `.markdown`, `.txt`, and unknown extensions so content auto-detection can
 * recognize WebVTT/SRT/JSON stored in `.txt` files before falling back to
 * `'markdown'`.
 */
export function formatHintFromFileName(fileName: string): TranscriptFormat | undefined {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.srt')) return 'srt';
  if (lower.endsWith('.jsonl')) return 'jsonl';
  if (lower.endsWith('.json')) return 'json';
  return undefined;
}

/**
 * Maps unambiguous multilingual role labels (with optional trailing numbering)
 * to a canonical speaker role, returning `null` for opaque names or generic
 * labels such as `"Speaker 1"` or `"Alice"`.
 */
export function recognizedSpeakerRole(speaker: string): SpeakerRole | null {
  const trimmed = speaker.trim();
  if (OMIT_ROLE_RE.test(trimmed)) return 'omit';
  if (INTERVIEWER_ROLE_RE.test(trimmed)) return 'interviewer';
  if (PARTICIPANT_ROLE_RE.test(trimmed)) return 'participant';
  return null;
}

/**
 * Resolves roles for detected speakers in order of first appearance:
 * 1. Valid explicit mapping entry (`explicitMapping[speaker]`),
 * 2. Unambiguous multilingual role label (`recognizedSpeakerRole`),
 * 3. Positional fallback only when `options?.fallbackPositional === true`,
 * 4. Otherwise fails closed with the ordered list of `unmappedSpeakers`.
 */
export function resolveSpeakerRoles(
  speakers: readonly string[],
  explicitMapping?: SpeakerMapping | null,
  options?: ResolveSpeakerRolesOptions
): ResolveSpeakerRolesResult {
  const uniqueSpeakers: string[] = [];
  const seen = new Set<string>();
  for (const speaker of speakers) {
    if (!seen.has(speaker)) {
      seen.add(speaker);
      uniqueSpeakers.push(speaker);
    }
  }

  const assigned: Record<string, SpeakerRole> = {};
  const unmatched: string[] = [];

  for (const speaker of uniqueSpeakers) {
    const hasExplicit =
      explicitMapping != null && Object.prototype.hasOwnProperty.call(explicitMapping, speaker);
    const explicitRole = hasExplicit ? explicitMapping[speaker] : undefined;
    if (explicitRole !== undefined) {
      if (isSpeakerRole(explicitRole)) {
        setSpeakerRole(assigned, speaker, explicitRole);
      } else {
        unmatched.push(speaker);
      }
      continue;
    }

    const recognized = recognizedSpeakerRole(speaker);
    if (recognized !== null) {
      setSpeakerRole(assigned, speaker, recognized);
    } else {
      unmatched.push(speaker);
    }
  }

  if (unmatched.length === 0) {
    return { ok: true, mapping: assigned };
  }

  if (options?.fallbackPositional !== true) {
    return { ok: false, unmappedSpeakers: unmatched };
  }

  if (uniqueSpeakers.length === 1) {
    setSpeakerRole(assigned, unmatched[0], 'participant');
    return { ok: true, mapping: assigned };
  }

  const hasInterviewer = Object.values(assigned).includes('interviewer');
  for (let index = 0; index < unmatched.length; index += 1) {
    const speaker = unmatched[index];
    setSpeakerRole(assigned, speaker, hasInterviewer ? 'participant' : index === 0 ? 'interviewer' : 'participant');
  }
  return { ok: true, mapping: assigned };
}

/** Smart default role assignments for detected speakers in order of first appearance. */
export function defaultSpeakerRoles(speakers: readonly string[]): Record<string, SpeakerRole> {
  const resolved = resolveSpeakerRoles(speakers, null, { fallbackPositional: true });
  return resolved.ok ? resolved.mapping : {};
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function cleanCueText(input: string): string {
  const withoutTags = input
    .replace(/<\d{1,2}:\d{2}:\d{2}[.,]\d{3}>/g, '')
    .replace(/<\/?[A-Za-z][^>]*>/g, '');
  return decodeHtmlEntities(withoutTags)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

function isValidSpeakerLabel(
  rawCandidate: string,
  confidence: 'explicit' | 'paragraph-start' | 'continuation',
  seenSpeakers: ReadonlySet<string>,
  docContext?: MarkdownSpeakerContext
): boolean {
  const trimmed = rawCandidate.trim();
  if (!isWellFormedLabelChars(trimmed)) return false;

  if (seenSpeakers.has(trimmed)) return true;

  const tokens = trimmed.split(/\s+/);
  if (tokens.length > 5) return false;

  const hasCjk = CJK_CHAR_RE.test(trimmed);
  if (hasCjk) {
    if (CJK_DISCOURSE_START_RE.test(trimmed) || CJK_DISCOURSE_END_RE.test(trimmed)) {
      return confidence === 'explicit';
    }
    if (confidence === 'continuation' && trimmed.length > 10) return false;
    return true;
  }

  if (confidence === 'explicit') return true;

  const lower = trimmed.toLowerCase();
  if (ENGLISH_DISCOURSE_LABELS.has(lower)) return false;

  const plainCount = docContext?.plainCounts.get(trimmed) ?? 0;
  const establishedCount = docContext?.establishedSpeakers.size ?? 0;
  const isRole = isRoleOrCodeSpeaker(trimmed);

  if (CONTEXTUAL_DISCOURSE_LABELS.has(lower)) {
    if (!docContext?.establishedSpeakers.has(trimmed) && plainCount < 2) {
      if (establishedCount >= 2 || seenSpeakers.size >= 2) return false;
      if ((lower === 'note' || lower === 'notes') && seenSpeakers.size >= 1) return false;
    }
  }

  if (tokens.length === 1 && !isRole && plainCount < 2) {
    if (establishedCount >= 2) return false;
    if (confidence === 'continuation' && seenSpeakers.size >= 2) return false;
    if (/^[a-z]+$/.test(trimmed) && (establishedCount >= 1 || seenSpeakers.size >= 2)) {
      return false;
    }
  }

  if (confidence === 'paragraph-start') {
    if (tokens.length > 4) return false;
    if (
      tokens.length >= 2 &&
      !isRole &&
      plainCount < 2 &&
      tokens.every((token) => /^[a-z]+$/.test(token))
    ) {
      return false;
    }
    return true;
  }

  // Mid-paragraph plain line without a blank line before it: accept single-token
  // names or capitalized / numbered multi-token names, and leave lowercase prose
  // clauses with colons inside the current speaker's paragraph.
  if (tokens.length === 1) return true;
  return tokens.every(
    (token) =>
      /^[A-Z0-9]/.test(token) ||
      NAME_PARTICLES.has(token)
  );
}

function detectFormat(trimmed: string): TranscriptFormat {
  if (/^WEBVTT(?:[ \t\n]|$)/.test(trimmed)) return 'vtt';
  if (
    /^(?:\d+[ \t]*\n)?\d{1,2}:\d{2}:\d{2}[,.]\d{3}[ \t]*-->[ \t]*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/.test(
      trimmed
    )
  ) {
    return 'srt';
  }
  if (trimmed.startsWith('[')) {
    if (/^\[\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?\]/.test(trimmed)) {
      return 'markdown';
    }
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      return 'markdown';
    }
  }
  if (trimmed.startsWith('{')) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      const nonEmptyLines = trimmed
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (nonEmptyLines.length >= 2 && nonEmptyLines[0].startsWith('{')) {
        return 'jsonl';
      }
      return 'json';
    }
  }
  return 'markdown';
}

function extractCueLineSpeaker(
  line: string,
  confidence: 'paragraph-start' | 'continuation',
  seenSpeakers: ReadonlySet<string>
): { speaker: string; text: string } | null {
  const dashMatch = /^(?:[-–—][ \t]+)(.+)$/.exec(line);
  const candidateLine = dashMatch ? dashMatch[1].trim() : line;
  const lineConfidence = dashMatch ? 'paragraph-start' : confidence;

  const boldIn = BOLD_INSIDE_COLON_RE.exec(candidateLine);
  if (boldIn && isValidSpeakerLabel(boldIn[1], 'explicit', seenSpeakers)) {
    return { speaker: boldIn[1].trim(), text: boldIn[2].trim() };
  }
  const boldOut = BOLD_OUTSIDE_COLON_RE.exec(candidateLine);
  if (boldOut && isValidSpeakerLabel(boldOut[1], 'explicit', seenSpeakers)) {
    return { speaker: boldOut[1].trim(), text: boldOut[3].trim() };
  }
  const bracket = BRACKET_SPEAKER_RE.exec(candidateLine);
  if (
    bracket &&
    !/^\d{1,2}:\d{2}/.test(bracket[1].trim()) &&
    isValidSpeakerLabel(bracket[1], 'explicit', seenSpeakers)
  ) {
    return { speaker: bracket[1].trim(), text: bracket[2].trim() };
  }
  const cjk = CJK_SPEAKER_RE.exec(candidateLine);
  if (cjk && isValidSpeakerLabel(cjk[1], lineConfidence, seenSpeakers)) {
    return { speaker: cjk[1].trim(), text: cjk[2].trim() };
  }
  const ascii = ASCII_SPEAKER_RE.exec(candidateLine);
  if (ascii && isValidSpeakerLabel(ascii[1], lineConfidence, seenSpeakers)) {
    return { speaker: ascii[1].trim(), text: (ascii[2] ?? '').trim() };
  }
  return null;
}

function makeSegment(
  speaker: string,
  text: string,
  timestamp: string | null,
  explicitOffsetMs?: number | null
): TranscriptSegment {
  const offsetMs =
    explicitOffsetMs !== undefined ? explicitOffsetMs : parseRecordingTimestampMs(timestamp);
  return { speaker, text, timestamp, offsetMs };
}

function appendPlainCueLines(
  rawChunk: string,
  timestamp: string,
  state: { currentSpeaker: string | null },
  seenSpeakers: Set<string>,
  out: TranscriptSegment[]
): void {
  const cleaned = cleanCueText(rawChunk);
  if (!cleaned) return;

  const lines = cleaned.split('\n');
  let activeSpeaker: string | null = null;
  let buffer: string[] = [];

  const flush = (): void => {
    if (activeSpeaker !== null && buffer.length > 0) {
      const text = buffer.join('\n').trim();
      if (text) {
        out.push(makeSegment(activeSpeaker, text, timestamp));
      }
    }
    buffer = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const prefixed = extractCueLineSpeaker(
      line,
      i === 0 ? 'paragraph-start' : 'continuation',
      seenSpeakers
    );
    if (prefixed) {
      flush();
      activeSpeaker = prefixed.speaker;
      state.currentSpeaker = prefixed.speaker;
      seenSpeakers.add(prefixed.speaker);
      if (prefixed.text) {
        buffer.push(prefixed.text);
      }
    } else {
      if (activeSpeaker === null) {
        activeSpeaker = state.currentSpeaker ?? 'Unknown';
        seenSpeakers.add(activeSpeaker);
      }
      buffer.push(line);
    }
  }

  flush();
}

function appendCueUtterances(
  payload: string,
  timestamp: string,
  state: { currentSpeaker: string | null },
  seenSpeakers: Set<string>,
  out: TranscriptSegment[]
): void {
  VOICE_OPEN_TAG_RE.lastIndex = 0;
  const openTags: Array<{ tagStart: number; contentStart: number; rawSpeaker: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = VOICE_OPEN_TAG_RE.exec(payload)) !== null) {
    openTags.push({
      tagStart: match.index,
      contentStart: match.index + match[0].length,
      rawSpeaker: match[1],
    });
  }

  if (openTags.length === 0) {
    appendPlainCueLines(payload, timestamp, state, seenSpeakers, out);
    return;
  }

  const leading = payload.slice(0, openTags[0].tagStart);
  if (cleanCueText(leading)) {
    appendPlainCueLines(leading, timestamp, state, seenSpeakers, out);
  }

  for (let idx = 0; idx < openTags.length; idx += 1) {
    const current = openTags[idx];
    const sliceEnd = idx + 1 < openTags.length ? openTags[idx + 1].tagStart : payload.length;
    const rawSpan = payload.slice(current.contentStart, sliceEnd);
    const speaker = cleanCueText(current.rawSpeaker);

    if (speaker) {
      state.currentSpeaker = speaker;
      seenSpeakers.add(speaker);
    }

    const closeMatch = /<\/v>/i.exec(rawSpan);
    if (!closeMatch) {
      const text = cleanCueText(rawSpan);
      if (speaker && text) {
        out.push(makeSegment(speaker, text, timestamp));
      }
      continue;
    }

    const insideVoice = rawSpan.slice(0, closeMatch.index);
    const afterVoice = rawSpan.slice(closeMatch.index + closeMatch[0].length);
    const newlineIdx = afterVoice.indexOf('\n');
    const inlineAfter = newlineIdx === -1 ? afterVoice : afterVoice.slice(0, newlineIdx);
    const restLinesAfter = newlineIdx === -1 ? '' : afterVoice.slice(newlineIdx + 1);

    const primaryText = cleanCueText(`${insideVoice}${inlineAfter}`);
    const cleanedRest = cleanCueText(restLinesAfter);

    if (!cleanedRest) {
      if (speaker && primaryText) {
        out.push(makeSegment(speaker, primaryText, timestamp));
      }
      continue;
    }

    const restLines = cleanedRest.split('\n');
    let voiceLines = primaryText ? [primaryText] : [];
    let splitIdx = restLines.length;
    for (let r = 0; r < restLines.length; r += 1) {
      if (extractCueLineSpeaker(restLines[r], 'continuation', seenSpeakers)) {
        splitIdx = r;
        break;
      }
      voiceLines.push(restLines[r]);
    }

    const combinedVoiceText = voiceLines.join('\n').trim();
    if (speaker && combinedVoiceText) {
      out.push(makeSegment(speaker, combinedVoiceText, timestamp));
    }
    if (splitIdx < restLines.length) {
      appendPlainCueLines(restLines.slice(splitIdx).join('\n'), timestamp, state, seenSpeakers, out);
    }
  }
}

function finalizeParsed(
  format: TranscriptFormat,
  items: TranscriptSegment[],
  sourceLabel: string | null = null
): ParseTranscriptResult {
  if (items.length === 0) {
    return {
      ok: false,
      reason: 'no-turns',
      error: 'No speaker turns with text were found in the transcript.',
    };
  }
  const speakers: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!seen.has(item.speaker)) {
      seen.add(item.speaker);
      speakers.push(item.speaker);
    }
  }
  return {
    ok: true,
    format,
    speakers,
    segments: items,
    sourceLabel,
  };
}

function parseVtt(normalized: string): ParseTranscriptResult {
  const blankNormalized = normalized.replace(/^[ \t]+$/gm, '').trim();
  const blocks = blankNormalized.split(/\n{2,}/);
  if (blocks.length === 0 || !/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(blocks[0])) {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'WebVTT input must begin with a WEBVTT header.',
    };
  }

  const out: TranscriptSegment[] = [];
  const seenSpeakers = new Set<string>();
  const state = { currentSpeaker: null as string | null };
  let sawTiming = false;

  for (let b = 1; b < blocks.length; b += 1) {
    const block = blocks[b].trim();
    if (!block) continue;
    if (/^(?:NOTE|STYLE|REGION)(?:[ \t\n]|$)/.test(block)) continue;

    const lines = block.split('\n');
    const timingIdx = lines.findIndex((line) => CUE_TIMING_RE.test(line.trim()));
    if (timingIdx === -1) continue;

    const timingMatch = CUE_TIMING_RE.exec(lines[timingIdx].trim());
    if (!timingMatch) continue;
    sawTiming = true;

    const payload = lines.slice(timingIdx + 1).join('\n').trim();
    if (!payload) continue;
    appendCueUtterances(payload, timingMatch[1], state, seenSpeakers, out);
  }

  if (!sawTiming) {
    return {
      ok: false,
      reason: 'no-turns',
      error: 'WebVTT input contains no timed dialogue cues.',
    };
  }
  return finalizeParsed('vtt', out);
}

function parseSrt(normalized: string): ParseTranscriptResult {
  const lines = normalized.replace(/^[ \t]+$/gm, '').split('\n');
  const timingIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (CUE_TIMING_RE.test(lines[i].trim())) {
      timingIndices.push(i);
    }
  }
  if (timingIndices.length === 0) {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'SubRip input contains no valid cue timing lines.',
    };
  }

  const out: TranscriptSegment[] = [];
  const seenSpeakers = new Set<string>();
  const state = { currentSpeaker: null as string | null };

  for (let k = 0; k < timingIndices.length; k += 1) {
    const idx = timingIndices[k];
    const timingMatch = CUE_TIMING_RE.exec(lines[idx].trim());
    if (!timingMatch) continue;

    let end = k + 1 < timingIndices.length ? timingIndices[k + 1] : lines.length;
    if (k + 1 < timingIndices.length && end - 1 > idx && /^\d+$/.test(lines[end - 1].trim())) {
      end -= 1;
    }
    const payload = lines.slice(idx + 1, end).join('\n').trim();
    if (!payload) continue;
    appendCueUtterances(payload, timingMatch[1], state, seenSpeakers, out);
  }

  return finalizeParsed('srt', out);
}

interface ParsedMarkdownHeader {
  speaker: string;
  text: string;
  timestamp: string | null;
}

function buildMarkdownSpeakerContext(lines: readonly string[]): MarkdownSpeakerContext {
  const plainCounts = new Map<string, number>();
  const establishedSpeakers = new Set<string>();

  const recordLine = (line: string): void => {
    const otter = OTTER_HEADER_RE.exec(line);
    if (otter && isSyntacticallyValidSpeaker(otter[1].trim())) {
      establishedSpeakers.add(otter[1].trim());
      return;
    }
    const tsMatch = TIMESTAMP_PREFIX_RE.exec(line);
    if (tsMatch) {
      recordLine(tsMatch[4].trim());
      return;
    }
    const boldIn = BOLD_INSIDE_COLON_RE.exec(line);
    if (boldIn && isSyntacticallyValidSpeaker(boldIn[1].trim())) {
      establishedSpeakers.add(boldIn[1].trim());
      return;
    }
    const boldOut = BOLD_OUTSIDE_COLON_RE.exec(line);
    if (boldOut && isSyntacticallyValidSpeaker(boldOut[1].trim())) {
      establishedSpeakers.add(boldOut[1].trim());
      return;
    }
    const bracket = BRACKET_SPEAKER_RE.exec(line);
    if (
      bracket &&
      !/^\d{1,2}:\d{2}/.test(bracket[1].trim()) &&
      isSyntacticallyValidSpeaker(bracket[1].trim())
    ) {
      establishedSpeakers.add(bracket[1].trim());
      return;
    }

    const plainMatch = CJK_SPEAKER_RE.exec(line) ?? ASCII_SPEAKER_RE.exec(line);
    if (!plainMatch) return;
    const candidate = plainMatch[1].trim();
    if (!isSyntacticallyValidSpeaker(candidate)) return;
    if (CJK_CHAR_RE.test(candidate)) {
      if (CJK_DISCOURSE_START_RE.test(candidate) || CJK_DISCOURSE_END_RE.test(candidate)) {
        return;
      }
    } else if (ENGLISH_DISCOURSE_LABELS.has(candidate.toLowerCase())) {
      return;
    }
    plainCounts.set(candidate, (plainCounts.get(candidate) ?? 0) + 1);
    if (isRoleOrCodeSpeaker(candidate)) {
      establishedSpeakers.add(candidate);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^(?:-{3,}|\*{3,})[ \t]*$/.test(trimmed)) continue;
    recordLine(trimmed);
  }

  for (const [candidate, count] of plainCounts) {
    if (count >= 2) {
      establishedSpeakers.add(candidate);
    }
  }

  if (establishedSpeakers.size < 2) {
    const questionKeys = [...plainCounts.keys()].filter((k) => k.toLowerCase() === 'question');
    const answerKeys = [...plainCounts.keys()].filter((k) => k.toLowerCase() === 'answer');
    if (questionKeys.length > 0 && answerKeys.length > 0) {
      for (const k of [...questionKeys, ...answerKeys]) establishedSpeakers.add(k);
    }
  }

  return { plainCounts, establishedSpeakers };
}

function matchSpeakerLine(
  line: string,
  confidence: 'explicit' | 'paragraph-start' | 'continuation',
  seenSpeakers: ReadonlySet<string>,
  inheritedTimestamp: string | null,
  docContext?: MarkdownSpeakerContext
): ParsedMarkdownHeader | null {
  const otter = OTTER_HEADER_RE.exec(line);
  if (otter && isValidSpeakerLabel(otter[1], 'explicit', seenSpeakers, docContext)) {
    return {
      speaker: otter[1].trim(),
      text: '',
      timestamp: otter[2],
    };
  }

  const tsMatch = TIMESTAMP_PREFIX_RE.exec(line);
  if (tsMatch) {
    const ts = tsMatch[1] ?? tsMatch[2] ?? tsMatch[3] ?? null;
    const inner = matchSpeakerLine(tsMatch[4], 'explicit', seenSpeakers, ts, docContext);
    if (inner) return inner;
  }

  const boldIn = BOLD_INSIDE_COLON_RE.exec(line);
  if (boldIn && isValidSpeakerLabel(boldIn[1], 'explicit', seenSpeakers, docContext)) {
    return {
      speaker: boldIn[1].trim(),
      text: boldIn[2].trim(),
      timestamp: inheritedTimestamp,
    };
  }

  const boldOut = BOLD_OUTSIDE_COLON_RE.exec(line);
  if (boldOut && isValidSpeakerLabel(boldOut[1], 'explicit', seenSpeakers, docContext)) {
    return {
      speaker: boldOut[1].trim(),
      text: boldOut[3].trim(),
      timestamp: boldOut[2] ?? inheritedTimestamp,
    };
  }

  const bracket = BRACKET_SPEAKER_RE.exec(line);
  if (
    bracket &&
    !/^\d{1,2}:\d{2}/.test(bracket[1].trim()) &&
    isValidSpeakerLabel(bracket[1], 'explicit', seenSpeakers, docContext)
  ) {
    return {
      speaker: bracket[1].trim(),
      text: bracket[2].trim(),
      timestamp: inheritedTimestamp,
    };
  }

  const cjk = CJK_SPEAKER_RE.exec(line);
  if (cjk && isValidSpeakerLabel(cjk[1], confidence, seenSpeakers, docContext)) {
    return {
      speaker: cjk[1].trim(),
      text: cjk[2].trim(),
      timestamp: inheritedTimestamp,
    };
  }

  const ascii = ASCII_SPEAKER_RE.exec(line);
  if (ascii && isValidSpeakerLabel(ascii[1], confidence, seenSpeakers, docContext)) {
    return {
      speaker: ascii[1].trim(),
      text: (ascii[2] ?? '').trim(),
      timestamp: inheritedTimestamp,
    };
  }

  return null;
}

function parseMarkdown(normalized: string): ParseTranscriptResult {
  const lines = normalized.split('\n');
  const docContext = buildMarkdownSpeakerContext(lines);
  const out: TranscriptSegment[] = [];
  const seenSpeakers = new Set<string>();

  let currentSpeaker: string | null = null;
  let currentTimestamp: string | null = null;
  let paragraphs: string[][] = [];
  let sawBlankSinceLastLine = true;
  let sawAnySpeakerHeader = false;

  const flushCurrent = (): void => {
    if (currentSpeaker === null) return;
    const text = paragraphs
      .map((para) => para.join('\n').trim())
      .filter((para) => para.length > 0)
      .join('\n\n')
      .trim();
    if (text.length > 0) {
      out.push(makeSegment(currentSpeaker, text, currentTimestamp));
    }
    currentSpeaker = null;
    currentTimestamp = null;
    paragraphs = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      sawBlankSinceLastLine = true;
      continue;
    }

    if (/^(?:-{3,}|\*{3,})[ \t]*$/.test(trimmed)) {
      sawBlankSinceLastLine = true;
      continue;
    }
    if (currentSpeaker === null && /^#{1,6}[ \t]+/.test(trimmed)) {
      sawBlankSinceLastLine = true;
      continue;
    }

    const confidence =
      currentSpeaker === null || sawBlankSinceLastLine
        ? 'paragraph-start'
        : 'continuation';
    const header = matchSpeakerLine(trimmed, confidence, seenSpeakers, null, docContext);
    if (header) {
      flushCurrent();
      sawAnySpeakerHeader = true;
      currentSpeaker = header.speaker;
      currentTimestamp = header.timestamp;
      seenSpeakers.add(header.speaker);
      paragraphs = header.text ? [[header.text]] : [];
      sawBlankSinceLastLine = false;
      continue;
    }

    if (currentSpeaker !== null) {
      if (sawBlankSinceLastLine || paragraphs.length === 0) {
        paragraphs.push([trimmed]);
      } else {
        paragraphs[paragraphs.length - 1].push(trimmed);
      }
      sawBlankSinceLastLine = false;
    } else {
      // Unlabeled text before any speaker header: keep scanning in case a
      // title/metadata block precedes the dialogue, or fail below if no speaker
      // header appears anywhere in the document.
      sawBlankSinceLastLine = false;
    }
  }

  flushCurrent();

  if (!sawAnySpeakerHeader) {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'No speaker-labeled lines were found in the transcript.',
    };
  }
  return finalizeParsed('markdown', out);
}

const JSON_MS_FIELDS = ['offsetMs', 'offset_ms', 'start_ms', 'startMs'] as const;
const JSON_START_FIELDS = ['start', 'startTime', 'start_time'] as const;
const JSON_TIMESTAMP_FIELDS = ['timestamp', 'time'] as const;

function extractJsonTiming(record: Record<string, unknown>): {
  timestamp: string | null;
  offsetMs: number | null;
} {
  let timestamp: string | null = null;
  for (const key of JSON_TIMESTAMP_FIELDS) {
    const raw = record[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      timestamp = raw.trim();
      break;
    }
  }

  let offsetMs: number | null = null;
  for (const key of JSON_MS_FIELDS) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      const parsed = millisToRecordingOffsetMs(value);
      if (parsed !== null) {
        offsetMs = parsed;
        break;
      }
    }
  }

  if (offsetMs === null) {
    for (const key of JSON_START_FIELDS) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        const parsed = secondsToRecordingOffsetMs(value);
        if (parsed !== null) {
          offsetMs = parsed;
          break;
        }
      } else if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = parseRecordingTimestampMs(value);
        if (parsed !== null) {
          offsetMs = parsed;
          if (timestamp === null) timestamp = value.trim();
          break;
        }
      }
    }
  }

  if (offsetMs === null) {
    for (const key of JSON_TIMESTAMP_FIELDS) {
      const raw = record[key];
      if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = parseRecordingTimestampMs(raw);
        if (parsed !== null) {
          offsetMs = parsed;
          break;
        }
      }
    }
  }

  if (timestamp === null && offsetMs !== null) {
    timestamp = formatRecordingOffset(offsetMs);
  }

  return { timestamp, offsetMs };
}

function parseJsonTurnRecord(
  record: Record<string, unknown>,
  out: TranscriptSegment[]
): string | null {
  let speaker: string;
  if (record.speaker !== undefined && record.speaker !== null) {
    if (typeof record.speaker !== 'string' || record.speaker.trim().length === 0) {
      return 'Each turn object must carry a non-empty "speaker" or "role" string.';
    }
    speaker = record.speaker.trim();
  } else if (record.role !== undefined && record.role !== null) {
    if (typeof record.role !== 'string' || record.role.trim().length === 0) {
      return 'Each turn object must carry a non-empty "speaker" or "role" string.';
    }
    speaker = record.role.trim();
  } else {
    // Unaligned WhisperX / diarization segments may omit speaker or set it to null.
    speaker = 'Unknown';
  }

  const rawText =
    typeof record.text === 'string'
      ? record.text
      : typeof record.content === 'string'
        ? record.content
        : null;
  if (rawText === null) {
    return 'Each turn object must carry a "text" or "content" string.';
  }

  const { timestamp, offsetMs } = extractJsonTiming(record);

  const trimmedText = rawText.trim();
  if (trimmedText.length > 0) {
    out.push(makeSegment(speaker, trimmedText, timestamp, offsetMs));
  }
  return null;
}

function extractJsonTurns(
  parsed: unknown,
  out: TranscriptSegment[]
): string | null {
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!isRecord(item)) {
        return 'Transcript JSON array items must be turn objects.';
      }
      const err = parseJsonTurnRecord(item, out);
      if (err !== null) return err;
    }
    return null;
  }

  if (isRecord(parsed)) {
    const listCandidate = Array.isArray(parsed.turns)
      ? parsed.turns
      : Array.isArray(parsed.messages)
        ? parsed.messages
        : Array.isArray(parsed.utterances)
          ? parsed.utterances
          : Array.isArray(parsed.segments)
            ? parsed.segments
            : null;
    if (listCandidate !== null) {
      return extractJsonTurns(listCandidate, out);
    }
    if ('speaker' in parsed || 'role' in parsed) {
      return parseJsonTurnRecord(parsed, out);
    }
  }

  return 'Transcript JSON must be an array of turn objects or an object with a "turns", "messages", "utterances", or "segments" array.';
}

function extractJsonSourceLabel(parsed: unknown): string | null {
  if (!isRecord(parsed) || typeof parsed.sourceLabel !== 'string') return null;
  const cleaned = truncateUtf16(
    parsed.sourceLabel.replace(CONTROL_CHARS_RE, ' ').trim(),
    MAX_SOURCE_LABEL_CHARS,
  ).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function parseJson(trimmed: string): ParseTranscriptResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'Input is not valid JSON.',
    };
  }

  const out: TranscriptSegment[] = [];
  const err = extractJsonTurns(parsed, out);
  if (err !== null) {
    return { ok: false, reason: 'invalid-format', error: err };
  }
  return finalizeParsed('json', out, extractJsonSourceLabel(parsed));
}

function parseJsonl(trimmed: string): ParseTranscriptResult {
  const lines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return { ok: false, reason: 'empty', error: 'Transcript is empty.' };
  }

  const out: TranscriptSegment[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return {
        ok: false,
        reason: 'invalid-format',
        error: `Line ${i + 1} is not valid JSON.`,
      };
    }
    if (!isRecord(parsed)) {
      return {
        ok: false,
        reason: 'invalid-format',
        error: `Line ${i + 1} must be a JSON object.`,
      };
    }
    const err = extractJsonTurns(parsed, out);
    if (err !== null) {
      return {
        ok: false,
        reason: 'invalid-format',
        error: `Line ${i + 1}: ${err}`,
      };
    }
  }

  return finalizeParsed('jsonl', out);
}

/**
 * Parses a raw transcript file (WebVTT, SubRip, speaker-labeled Markdown/text,
 * JSON, or JSON Lines) into speaker-attributed dialogue items and unique
 * speakers in order of first appearance.
 */
export function parseTranscriptSource(
  source: string,
  options?: ParseTranscriptOptions
): ParseTranscriptResult {
  if (typeof source !== 'string') {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'Transcript source must be a string.',
    };
  }

  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      error: 'Transcript is empty.',
    };
  }

  if (options?.formatHint !== undefined && !isTranscriptFormat(options.formatHint)) {
    return {
      ok: false,
      reason: 'invalid-format',
      error: 'Unsupported transcript format hint.',
    };
  }

  const format = options?.formatHint ?? detectFormat(trimmed);
  switch (format) {
    case 'vtt':
      return parseVtt(normalized);
    case 'srt':
      return parseSrt(normalized);
    case 'json':
      return parseJson(trimmed);
    case 'jsonl':
      return parseJsonl(trimmed);
    case 'markdown':
      return parseMarkdown(normalized);
  }
}

export function joinSeparatorForFormat(format?: TranscriptFormat): ' ' | '\n\n' {
  return format === 'vtt' || format === 'srt' ? ' ' : '\n\n';
}

function resolveSegmentOffsetMs(segment: TranscriptSegment): number | null {
  if (segment.offsetMs === null) return null;
  if (typeof segment.offsetMs === 'number') {
    return millisToRecordingOffsetMs(segment.offsetMs);
  }
  return parseRecordingTimestampMs(segment.timestamp);
}

/**
 * Maps detected speakers to `'interviewer' | 'participant' | 'omit'`, merges
 * adjacent same-role turns when enabled (default `true`), checks the
 * `MAX_ANSWER_CHARS` (`20,000`-character) per-turn bound, and requires at least
 * one `'participant'` turn.
 */
export function applySpeakerMapping(
  segments: readonly TranscriptSegment[],
  mapping: SpeakerMapping,
  options?: ApplySpeakerMappingOptions
): ApplySpeakerMappingResult {
  const mergeAdjacent = options?.mergeAdjacent ?? true;
  const separator = joinSeparatorForFormat(options?.format);
  const turns: ImportedTurn[] = [];

  for (const item of segments) {
    const role = Object.prototype.hasOwnProperty.call(mapping, item.speaker)
      ? mapping[item.speaker]
      : undefined;
    if (!isSpeakerRole(role)) {
      return {
        ok: false,
        reason: 'unmapped-speaker',
        speaker: item.speaker,
        error: `Speaker "${item.speaker}" is not mapped to interviewer, participant, or omit.`,
      };
    }
    if (role === 'omit') continue;

    const text = item.text.trim();
    if (text.length === 0) continue;

    const offsetMs = resolveSegmentOffsetMs(item);
    const previous = turns.length > 0 ? turns[turns.length - 1] : undefined;
    if (mergeAdjacent && previous && previous.role === role) {
      turns[turns.length - 1] = {
        role,
        text: `${previous.text}${separator}${text}`,
        offsetMs: previous.offsetMs ?? null,
      };
    } else {
      turns.push({ role, text, offsetMs });
    }
  }

  for (let i = 0; i < turns.length; i += 1) {
    if (turns[i].text.length > MAX_ANSWER_CHARS) {
      return {
        ok: false,
        reason: 'turn-too-long',
        turnIndex: i,
        error: `Turn ${i + 1} exceeds the ${MAX_ANSWER_CHARS}-character limit (${turns[i].text.length} characters).`,
      };
    }
  }

  if (!turns.some((turn) => turn.role === 'participant')) {
    return {
      ok: false,
      reason: 'no-participant-turns',
      error: 'Imported transcript must include at least one participant turn.',
    };
  }

  return { ok: true, turns };
}

/**
 * Maps segments to `'interviewer' | 'participant' | 'omit'` while preserving
 * cleaned original speaker labels, joining adjacent turns from the same speaker
 * (`" "` for `.vtt`/`.srt` caption cues, `"\n\n"` for `'markdown' | 'json' | 'jsonl'`)
 * up to `MAX_ANSWER_CHARS` per turn.
 */
export function mergeImportedSegments(
  segments: readonly TranscriptSegment[],
  mapping: SpeakerMapping,
  options?: MergeImportedSegmentsOptions
): MergeImportedSegmentsResult {
  const validated = applySpeakerMapping(segments, mapping, {
    mergeAdjacent: false,
    format: options?.format,
  });
  if (!validated.ok) return validated;

  const separator = joinSeparatorForFormat(options?.format);
  const turns: ImportedSpeakerTurn[] = [];

  for (const segment of segments) {
    const role = Object.prototype.hasOwnProperty.call(mapping, segment.speaker)
      ? mapping[segment.speaker]
      : undefined;
    if (role !== 'interviewer' && role !== 'participant') continue;
    const text = segment.text.trim();
    if (text.length === 0) continue;

    const cleanedSpeaker = truncateUtf16(
      segment.speaker.replace(CONTROL_CHARS_RE, ' ').trim(),
      MAX_SPEAKER_LABEL_CHARS,
    ).trim();
    const speaker = cleanedSpeaker.length > 0 ? cleanedSpeaker : null;
    const offsetMs = resolveSegmentOffsetMs(segment);
    const previous = turns[turns.length - 1];
    if (
      previous &&
      previous.role === role &&
      previous.speaker === speaker &&
      previous.text.length + separator.length + text.length <= MAX_ANSWER_CHARS
    ) {
      turns[turns.length - 1] = {
        role,
        speaker,
        text: `${previous.text}${separator}${text}`,
        offsetMs: previous.offsetMs ?? null,
      };
    } else {
      turns.push({ role, speaker, text, offsetMs });
    }
  }

  let totalChars = 0;
  let participantTurns = 0;
  for (const turn of turns) {
    totalChars += turn.text.length;
    if (turn.role === 'participant') participantTurns += 1;
  }

  return { ok: true, turns, participantTurns, totalChars };
}
