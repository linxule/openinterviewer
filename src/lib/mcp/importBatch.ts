import { utf8Bytes } from '@/lib/byteSize';
import { MAX_ANSWER_CHARS, MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { INTERVIEW_LANGUAGES, isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import { extractDocxTranscript, MAX_DOCX_BYTES } from '@/lib/import/docx';
import {
  MAX_SOURCE_LABEL_CHARS,
  mergeImportedSegments,
  parseTranscriptSource,
  resolveSpeakerRoles,
  SPEAKER_ROLES,
  truncateUtf16,
  type ParseTranscriptResult,
  type SpeakerMapping,
  type SpeakerRole,
  type TranscriptFormat,
} from '@/lib/import/parseTranscript';
import { isValidRecordingOffsetMs } from '@/lib/import/timestamps';
import type { PersonActor } from '@/lib/researcherActor';
import { hasLoneSurrogate } from '@/lib/stimulus/bridge';
import type {
  Forbidden,
  Held,
  ImportInterviewTurnInput,
  InterviewListItem,
  Invalid,
  NotFound,
  Unavailable,
  WorkspaceMethods,
} from '@/lib/storage/methods';
import { WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import type { WorkspaceHoldReason } from '@/lib/storage/types';
import { MAX_RESULT_BYTES } from './limits';
import type { OperationCallOptions } from './sandbox';
import { isRecord } from './values';

export const MAX_BATCH_IMPORT_ITEMS = 50;
/** Maximum aggregate uncompressed `.docx` XML bytes across all items in one batch (16 MiB). */
export const MAX_BATCH_DOCX_XML_BYTES = 16 * 1024 * 1024;

const STUDY_ID = /^[A-Za-z0-9-]{1,128}$/;
const MAX_IMPORT_KEY_CHARS = 256;
const MAX_SPEAKER_LABEL_CHARS = 200;
const MAX_DATE_MS = 8_640_000_000_000_000;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_DIAGNOSTIC_SPEAKERS = 32;
const MAX_DIAGNOSTIC_SPEAKER_CHARS = 200;
const MAX_ERROR_TEXT_CHARS = 500;
const MAX_INVALID_ITEMS_BYTES = MAX_RESULT_BYTES - 16_384;
const MAX_DOCX_BASE64_CHARS = Math.ceil(MAX_DOCX_BYTES / 3) * 4;
const INVALID_BASE64_ERROR = 'docxBase64 must be valid standard RFC-4648 base64 with no whitespace.';

const BASE64_TABLE = (() => {
  const table = new Int8Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i += 1) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

export const IMPORT_BATCH_ERROR_REASONS = [
  'duplicate-key',
  'invalid-item',
  'empty',
  'invalid-format',
  'no-turns',
  'unmapped-speaker',
  'turn-too-long',
  'no-participant-turns',
  'transcript-too-long',
] as const;

export type ImportBatchItemErrorReason = (typeof IMPORT_BATCH_ERROR_REASONS)[number];

export type ImportBatchItemInput = {
  idempotencyKey: string;
  language?: InterviewLanguage;
  conductedAt?: number | null;
  sourceLabel?: string | null;
  turns?: ImportInterviewTurnInput[];
  text?: string;
  docxBase64?: string;
  formatHint?: TranscriptFormat;
  speakerMapping?: { [speaker: string]: SpeakerRole };
};

export type ImportInterviewsInput = {
  studyId: string;
  language?: InterviewLanguage;
  items: ImportBatchItemInput[];
};

export type ImportBatchItemError = {
  index: number;
  idempotencyKey: string;
  sourceLabel: string | null;
  reason: ImportBatchItemErrorReason;
  error: string;
  detectedSpeakers?: string[];
  unmappedSpeakers?: string[];
};

export type ImportBatchItemResult =
  | {
      index: number;
      idempotencyKey: string;
      status: 'imported';
      interview: InterviewListItem;
      replayed: boolean;
    }
  | {
      index: number;
      idempotencyKey: string;
      status: 'held';
      reason: WorkspaceHoldReason;
    }
  | {
      index: number;
      idempotencyKey: string;
      status: 'key-reused' | 'invalid' | 'forbidden' | 'not-found' | 'unavailable' | 'ambiguous' | 'skipped';
    };

export type ImportInterviewsReply =
  | {
      status: 'completed';
      importedCount: number;
      replayedCount: number;
      failedCount: number;
      results: ImportBatchItemResult[];
    }
  | {
      status: 'invalid-items';
      errors: ImportBatchItemError[];
    }
  | Invalid
  | Forbidden
  | NotFound
  | Held
  | Unavailable;

type PreparedImportItem = {
  index: number;
  idempotencyKey: string;
  language: InterviewLanguage;
  conductedAt: number | null;
  sourceLabel: string | null;
  turns: ImportInterviewTurnInput[];
};

function isRepresentableTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE_MS;
}

function isSpeakerRole(value: unknown): value is SpeakerRole {
  return typeof value === 'string' && (SPEAKER_ROLES as readonly string[]).includes(value);
}

function isValidSpeakerMapping(value: unknown): value is SpeakerMapping {
  if (!isRecord(value)) return false;
  for (const role of Object.values(value)) {
    if (!isSpeakerRole(role)) return false;
  }
  return true;
}

function errorKeyOf(value: unknown): string {
  if (typeof value !== 'string' || hasLoneSurrogate(value)) return '';
  return truncateUtf16(value.trim(), MAX_IMPORT_KEY_CHARS);
}

function diagnosticSpeakers(
  speakers: readonly string[],
  maxItems = MAX_DIAGNOSTIC_SPEAKERS,
  maxChars = MAX_DIAGNOSTIC_SPEAKER_CHARS,
): string[] {
  return speakers.slice(0, maxItems).map((label) => truncateUtf16(label, maxChars));
}

function boundInvalidItemErrors(errors: ImportBatchItemError[]): ImportBatchItemError[] {
  let current = errors.map((entry) => ({
    ...entry,
    error: truncateUtf16(entry.error, MAX_ERROR_TEXT_CHARS),
  }));
  const fits = (list: ImportBatchItemError[]) =>
    utf8Bytes(JSON.stringify({ status: 'invalid-items', errors: list })) <= MAX_INVALID_ITEMS_BYTES;

  if (fits(current)) return current;

  for (const [maxItems, maxChars] of [[8, 80], [4, 48], [2, 32], [0, 0]] as const) {
    current = current.map((entry) => {
      const { detectedSpeakers, unmappedSpeakers, ...base } = entry;
      if (maxItems === 0) return base;
      return {
        ...base,
        ...(detectedSpeakers ? { detectedSpeakers: diagnosticSpeakers(detectedSpeakers, maxItems, maxChars) } : {}),
        ...(unmappedSpeakers ? { unmappedSpeakers: diagnosticSpeakers(unmappedSpeakers, maxItems, maxChars) } : {}),
      };
    });
    if (fits(current)) return current;
  }

  return current.map((entry) => ({
    ...entry,
    idempotencyKey: truncateUtf16(entry.idempotencyKey, 120),
    sourceLabel: entry.sourceLabel !== null ? truncateUtf16(entry.sourceLabel, 120) : null,
    error: truncateUtf16(entry.error, 200),
  }));
}

function errorLabelOf(value: unknown): string | null {
  if (
    typeof value !== 'string'
    || value.length > MAX_SOURCE_LABEL_CHARS
    || CONTROL_CHAR_RE.test(value)
    || hasLoneSurrogate(value)
  ) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function validateStructuredTurns(
  turns: unknown,
  index: number,
  idempotencyKey: string,
  sourceLabel: string | null,
): { ok: true; turns: ImportInterviewTurnInput[] } | { ok: false; error: ImportBatchItemError } {
  if (!Array.isArray(turns)) {
    return {
      ok: false,
      error: { index, idempotencyKey, sourceLabel, reason: 'invalid-item', error: 'turns must be an array.' },
    };
  }
  if (turns.length === 0) {
    return {
      ok: false,
      error: { index, idempotencyKey, sourceLabel, reason: 'no-turns', error: 'turns must contain at least one turn.' },
    };
  }

  const normalized: ImportInterviewTurnInput[] = [];
  let totalChars = 0;
  let hasParticipant = false;

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!isRecord(turn)) {
      return {
        ok: false,
        error: { index, idempotencyKey, sourceLabel, reason: 'invalid-item', error: `Turn ${i + 1} must be an object.` },
      };
    }
    if (turn.role !== 'interviewer' && turn.role !== 'participant') {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'invalid-item',
          error: `Turn ${i + 1} role must be "interviewer" or "participant".`,
        },
      };
    }
    if (typeof turn.text !== 'string' || turn.text.trim() === '' || hasLoneSurrogate(turn.text)) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'invalid-item',
          error: `Turn ${i + 1} text must be a non-empty valid UTF-16 string.`,
        },
      };
    }
    if (turn.text.length > MAX_ANSWER_CHARS) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'turn-too-long',
          error: `Turn ${i + 1} exceeds the ${MAX_ANSWER_CHARS}-character limit (${turn.text.length} characters).`,
        },
      };
    }
    if (
      turn.speaker !== undefined
      && turn.speaker !== null
      && (
        typeof turn.speaker !== 'string'
        || turn.speaker.length > MAX_SPEAKER_LABEL_CHARS
        || CONTROL_CHAR_RE.test(turn.speaker)
        || hasLoneSurrogate(turn.speaker)
      )
    ) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'invalid-item',
          error: `Turn ${i + 1} speaker must be a string up to ${MAX_SPEAKER_LABEL_CHARS} characters with no control characters.`,
        },
      };
    }
    if (turn.offsetMs !== undefined && turn.offsetMs !== null && !isValidRecordingOffsetMs(turn.offsetMs)) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'invalid-item',
          error: `Turn ${i + 1} offsetMs must be a valid non-negative millisecond offset.`,
        },
      };
    }

    totalChars += turn.text.length;
    if (totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey,
          sourceLabel,
          reason: 'transcript-too-long',
          error: `Imported transcript exceeds the ${MAX_IMPORTED_TRANSCRIPT_CHARS}-character limit.`,
        },
      };
    }
    if (turn.role === 'participant') hasParticipant = true;

    const speaker = typeof turn.speaker === 'string' && turn.speaker.trim() !== '' ? turn.speaker.trim() : null;
    normalized.push({
      role: turn.role,
      text: turn.text,
      ...(speaker !== null ? { speaker } : {}),
      ...(turn.offsetMs !== undefined && turn.offsetMs !== null ? { offsetMs: turn.offsetMs } : {}),
    });
  }

  if (!hasParticipant) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey,
        sourceLabel,
        reason: 'no-participant-turns',
        error: 'Imported transcript must include at least one participant turn.',
      },
    };
  }

  return { ok: true, turns: normalized };
}

function decodeStrictBase64(
  raw: string,
): { ok: true; bytes: Uint8Array } | { ok: false; reason: 'empty' | 'invalid-item' | 'invalid-format'; error: string } {
  if (raw.length === 0) {
    return { ok: false, reason: 'empty', error: 'Word document is empty.' };
  }
  if (raw.length > MAX_DOCX_BASE64_CHARS) {
    return { ok: false, reason: 'invalid-format', error: 'Word document exceeds the 4 MiB size limit.' };
  }
  if (raw.length % 4 !== 0) {
    return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
  }

  const len = raw.length;
  const pad = raw.charCodeAt(len - 1) === 0x3d
    ? (raw.charCodeAt(len - 2) === 0x3d ? 2 : 1)
    : 0;
  const byteLength = (len / 4) * 3 - pad;
  if (byteLength > MAX_DOCX_BYTES) {
    return { ok: false, reason: 'invalid-format', error: 'Word document exceeds the 4 MiB size limit.' };
  }

  const bytes = new Uint8Array(byteLength);
  const fullEnd = pad === 0 ? len : len - 4;
  let out = 0;

  for (let i = 0; i < fullEnd; i += 4) {
    const k0 = raw.charCodeAt(i);
    const k1 = raw.charCodeAt(i + 1);
    const k2 = raw.charCodeAt(i + 2);
    const k3 = raw.charCodeAt(i + 3);
    if ((k0 | k1 | k2 | k3) >= 128) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    const c0 = BASE64_TABLE[k0];
    const c1 = BASE64_TABLE[k1];
    const c2 = BASE64_TABLE[k2];
    const c3 = BASE64_TABLE[k3];
    if ((c0 | c1 | c2 | c3) < 0) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    bytes[out++] = (c0 << 2) | (c1 >> 4);
    bytes[out++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    bytes[out++] = ((c2 & 0x03) << 6) | c3;
  }

  if (pad === 2) {
    const k0 = raw.charCodeAt(fullEnd);
    const k1 = raw.charCodeAt(fullEnd + 1);
    if ((k0 | k1) >= 128) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    const c0 = BASE64_TABLE[k0];
    const c1 = BASE64_TABLE[k1];
    if ((c0 | c1) < 0 || (c1 & 0x0f) !== 0) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    bytes[out] = (c0 << 2) | (c1 >> 4);
  } else if (pad === 1) {
    const k0 = raw.charCodeAt(fullEnd);
    const k1 = raw.charCodeAt(fullEnd + 1);
    const k2 = raw.charCodeAt(fullEnd + 2);
    if ((k0 | k1 | k2) >= 128) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    const c0 = BASE64_TABLE[k0];
    const c1 = BASE64_TABLE[k1];
    const c2 = BASE64_TABLE[k2];
    if ((c0 | c1 | c2) < 0 || (c2 & 0x03) !== 0) {
      return { ok: false, reason: 'invalid-item', error: INVALID_BASE64_ERROR };
    }
    bytes[out++] = (c0 << 2) | (c1 >> 4);
    bytes[out] = ((c1 & 0x0f) << 4) | (c2 >> 2);
  }

  return { ok: true, bytes };
}

async function validateAndPrepareItem(
  rawItem: unknown,
  index: number,
  defaultLanguage: unknown,
  seenKeys: Set<string>,
  docxBudget: { remainingXmlBytes: number },
): Promise<{ ok: true; item: PreparedImportItem } | { ok: false; error: ImportBatchItemError }> {
  if (!isRecord(rawItem)) {
    return {
      ok: false,
      error: { index, idempotencyKey: '', sourceLabel: null, reason: 'invalid-item', error: 'Item must be an object.' },
    };
  }

  const safeKey = errorKeyOf(rawItem.idempotencyKey);
  const safeLabel = errorLabelOf(rawItem.sourceLabel);

  if (
    typeof rawItem.idempotencyKey !== 'string'
    || safeKey.length === 0
    || rawItem.idempotencyKey.length > MAX_IMPORT_KEY_CHARS
    || CONTROL_CHAR_RE.test(rawItem.idempotencyKey)
    || hasLoneSurrogate(rawItem.idempotencyKey)
  ) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: safeLabel,
        reason: 'invalid-item',
        error: `idempotencyKey must be a non-empty string up to ${MAX_IMPORT_KEY_CHARS} characters with no control characters.`,
      },
    };
  }

  if (seenKeys.has(safeKey)) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: safeLabel,
        reason: 'duplicate-key',
        error: `Duplicate idempotencyKey "${safeKey}" in the same batch.`,
      },
    };
  }
  seenKeys.add(safeKey);

  const effectiveLanguage = rawItem.language !== undefined ? rawItem.language : defaultLanguage;
  if (!isInterviewLanguage(effectiveLanguage)) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: safeLabel,
        reason: 'invalid-item',
        error: `language must be one of: ${INTERVIEW_LANGUAGES.join(', ')}.`,
      },
    };
  }

  if (rawItem.conductedAt !== undefined && rawItem.conductedAt !== null && !isRepresentableTime(rawItem.conductedAt)) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: safeLabel,
        reason: 'invalid-item',
        error: 'conductedAt must be an epoch millisecond integer between 0 and 8640000000000000.',
      },
    };
  }
  const conductedAt = rawItem.conductedAt ?? null;

  if (
    rawItem.sourceLabel !== undefined
    && rawItem.sourceLabel !== null
    && (
      typeof rawItem.sourceLabel !== 'string'
      || rawItem.sourceLabel.length > MAX_SOURCE_LABEL_CHARS
      || CONTROL_CHAR_RE.test(rawItem.sourceLabel)
      || hasLoneSurrogate(rawItem.sourceLabel)
    )
  ) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: null,
        reason: 'invalid-item',
        error: `sourceLabel must be a string up to ${MAX_SOURCE_LABEL_CHARS} characters with no control characters.`,
      },
    };
  }
  const explicitSourceLabel = safeLabel;

  const hasTurns = rawItem.turns !== undefined;
  const hasText = rawItem.text !== undefined;
  const hasDocx = rawItem.docxBase64 !== undefined;
  if ([hasTurns, hasText, hasDocx].filter(Boolean).length !== 1) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: explicitSourceLabel,
        reason: 'invalid-item',
        error: 'Provide exactly one of turns, text, or docxBase64 for each item.',
      },
    };
  }

  if (hasTurns) {
    const validated = validateStructuredTurns(rawItem.turns, index, safeKey, explicitSourceLabel);
    if (!validated.ok) return validated;
    return {
      ok: true,
      item: {
        index,
        idempotencyKey: safeKey,
        language: effectiveLanguage,
        conductedAt,
        sourceLabel: explicitSourceLabel,
        turns: validated.turns,
      },
    };
  }

  if (hasDocx && rawItem.formatHint !== undefined) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: explicitSourceLabel,
        reason: 'invalid-item',
        error: 'formatHint cannot be set when docxBase64 is provided.',
      },
    };
  }

  let speakerMapping: SpeakerMapping | null = null;
  if (rawItem.speakerMapping !== undefined && rawItem.speakerMapping !== null) {
    if (!isValidSpeakerMapping(rawItem.speakerMapping)) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: 'invalid-item',
          error: 'speakerMapping must map speaker names to interviewer, participant, or omit.',
        },
      };
    }
    speakerMapping = rawItem.speakerMapping;
  }

  let parsed: ParseTranscriptResult;
  if (hasText) {
    if (typeof rawItem.text !== 'string' || hasLoneSurrogate(rawItem.text)) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: 'invalid-item',
          error: 'text must be a valid UTF-16 string.',
        },
      };
    }
    parsed = parseTranscriptSource(
      rawItem.text,
      rawItem.formatHint !== undefined ? { formatHint: rawItem.formatHint as TranscriptFormat } : undefined,
    );
  } else {
    if (typeof rawItem.docxBase64 !== 'string') {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: 'invalid-item',
          error: 'docxBase64 must be a base64-encoded string.',
        },
      };
    }
    const decoded = decodeStrictBase64(rawItem.docxBase64);
    if (!decoded.ok) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: decoded.reason,
          error: decoded.error,
        },
      };
    }
    if (docxBudget.remainingXmlBytes <= 0) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: 'invalid-format',
          error: 'Batch Word document XML exceeds the 16 MiB total uncompressed size limit.',
        },
      };
    }
    const extracted = await extractDocxTranscript(decoded.bytes, { maxXmlBytes: docxBudget.remainingXmlBytes });
    if (!extracted.ok) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: explicitSourceLabel,
          reason: extracted.reason === 'empty' ? 'empty' : 'invalid-format',
          error: extracted.error,
        },
      };
    }
    docxBudget.remainingXmlBytes = Math.max(0, docxBudget.remainingXmlBytes - extracted.xmlByteLength);
    parsed = extracted.parsed;
  }
  if (!parsed.ok) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: explicitSourceLabel,
        reason: parsed.reason,
        error: parsed.error,
      },
    };
  }

  const resolvedSourceLabel = explicitSourceLabel ?? parsed.sourceLabel ?? null;
  if (resolvedSourceLabel !== null && hasLoneSurrogate(resolvedSourceLabel)) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: explicitSourceLabel,
        reason: 'invalid-item',
        error: 'Transcript sourceLabel contains an invalid UTF-16 surrogate.',
      },
    };
  }

  const roles = resolveSpeakerRoles(parsed.speakers, speakerMapping, { fallbackPositional: false });
  if (!roles.ok) {
    const detected = diagnosticSpeakers(parsed.speakers);
    const unmapped = diagnosticSpeakers(roles.unmappedSpeakers);
    const preview = unmapped.slice(0, 8).join(', ');
    const extra = roles.unmappedSpeakers.length > 8 ? ` (+${roles.unmappedSpeakers.length - 8} more)` : '';
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: resolvedSourceLabel,
        reason: 'unmapped-speaker',
        error: truncateUtf16(
          `Unmapped speaker(s): ${preview}${extra}. Provide speakerMapping with interviewer, participant, or omit.`,
          MAX_ERROR_TEXT_CHARS,
        ),
        detectedSpeakers: detected,
        unmappedSpeakers: unmapped,
      },
    };
  }

  const merged = mergeImportedSegments(parsed.segments, roles.mapping, { format: parsed.format });
  if (!merged.ok) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: resolvedSourceLabel,
        reason: merged.reason,
        error: merged.error,
      },
    };
  }

  if (merged.totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      error: {
        index,
        idempotencyKey: safeKey,
        sourceLabel: resolvedSourceLabel,
        reason: 'transcript-too-long',
        error: `Imported transcript has ${merged.totalChars} characters, exceeding the ${MAX_IMPORTED_TRANSCRIPT_CHARS}-character limit.`,
      },
    };
  }

  const preparedTurns: ImportInterviewTurnInput[] = [];
  for (let i = 0; i < merged.turns.length; i += 1) {
    const turn = merged.turns[i];
    if (hasLoneSurrogate(turn.text) || (turn.speaker !== null && hasLoneSurrogate(turn.speaker))) {
      return {
        ok: false,
        error: {
          index,
          idempotencyKey: safeKey,
          sourceLabel: resolvedSourceLabel,
          reason: 'invalid-item',
          error: `Turn ${i + 1} contains an invalid UTF-16 surrogate.`,
        },
      };
    }
    preparedTurns.push({
      role: turn.role,
      text: turn.text,
      ...(turn.speaker !== null ? { speaker: turn.speaker } : {}),
      ...(turn.offsetMs !== undefined && turn.offsetMs !== null ? { offsetMs: turn.offsetMs } : {}),
    });
  }

  return {
    ok: true,
    item: {
      index,
      idempotencyKey: safeKey,
      language: effectiveLanguage,
      conductedAt,
      sourceLabel: resolvedSourceLabel,
      turns: preparedTurns,
    },
  };
}

function summarizeBatch(results: ImportBatchItemResult[]): ImportInterviewsReply {
  let importedCount = 0;
  let replayedCount = 0;
  let failedCount = 0;
  for (const entry of results) {
    if (entry.status === 'imported') {
      importedCount += 1;
      if (entry.replayed) replayedCount += 1;
    } else {
      failedCount += 1;
    }
  }
  return { status: 'completed', importedCount, replayedCount, failedCount, results };
}

/**
 * Validates every item in a transcript batch upfront (writing nothing when any
 * item fails validation), then commits prepared items sequentially to the
 * workspace store using `methods.importInterview` (`paid: false`).
 */
export async function importInterviewBatch(
  methods: Pick<WorkspaceMethods, 'importInterview'>,
  actor: PersonActor,
  input: Record<string, unknown>,
  options?: OperationCallOptions,
): Promise<ImportInterviewsReply> {
  const { studyId, language, items } = input;
  if (
    typeof studyId !== 'string'
    || !STUDY_ID.test(studyId)
    || !Array.isArray(items)
    || items.length === 0
    || items.length > MAX_BATCH_IMPORT_ITEMS
  ) {
    return { status: 'invalid' };
  }

  const isStopped = () =>
    Boolean(options?.signal?.aborted || (options?.deadlineAt !== undefined && Date.now() >= options.deadlineAt));

  const prepared: PreparedImportItem[] = [];
  const errors: ImportBatchItemError[] = [];
  const seenKeys = new Set<string>();
  const docxBudget = { remainingXmlBytes: MAX_BATCH_DOCX_XML_BYTES };

  for (let index = 0; index < items.length; index += 1) {
    if (isStopped()) {
      return summarizeBatch(
        items.map((raw, i) => ({
          index: i,
          idempotencyKey: isRecord(raw) ? errorKeyOf(raw.idempotencyKey) : '',
          status: 'skipped' as const,
        })),
      );
    }
    const result = await validateAndPrepareItem(items[index], index, language, seenKeys, docxBudget);
    if (result.ok) {
      prepared.push(result.item);
    } else {
      errors.push(result.error);
    }
  }

  if (errors.length > 0) {
    return { status: 'invalid-items', errors: boundInvalidItemErrors(errors) };
  }

  const results: ImportBatchItemResult[] = [];
  const appendSkippedFrom = (startIndex: number) => {
    for (let j = startIndex; j < prepared.length; j += 1) {
      results.push({ index: prepared[j].index, idempotencyKey: prepared[j].idempotencyKey, status: 'skipped' });
    }
  };

  for (let index = 0; index < prepared.length; index += 1) {
    if (isStopped()) {
      appendSkippedFrom(index);
      break;
    }

    const item = prepared[index];
    let reply: Awaited<ReturnType<WorkspaceMethods['importInterview']>>;
    try {
      reply = await methods.importInterview({
        actor,
        studyId,
        idempotencyKey: item.idempotencyKey,
        language: item.language,
        turns: item.turns,
        conductedAt: item.conductedAt,
        sourceLabel: item.sourceLabel,
        now: Date.now(),
      });
    } catch (error) {
      reply = { status: error instanceof WorkspaceStoreUnavailableError ? 'unavailable' : 'ambiguous' };
    }

    if (
      index === 0
      && (reply.status === 'forbidden' || reply.status === 'not-found' || reply.status === 'held' || reply.status === 'unavailable')
    ) {
      return reply;
    }

    if (reply.status === 'imported') {
      results.push({
        index: item.index,
        idempotencyKey: item.idempotencyKey,
        status: 'imported',
        interview: reply.interview,
        replayed: reply.replayed,
      });
      continue;
    }

    if (reply.status === 'key-reused' || reply.status === 'invalid') {
      results.push({ index: item.index, idempotencyKey: item.idempotencyKey, status: reply.status });
      continue;
    }

    if (reply.status === 'held') {
      results.push({ index: item.index, idempotencyKey: item.idempotencyKey, status: 'held', reason: reply.reason });
    } else {
      results.push({ index: item.index, idempotencyKey: item.idempotencyKey, status: reply.status });
    }
    appendSkippedFrom(index + 1);
    break;
  }

  return summarizeBatch(results);
}
