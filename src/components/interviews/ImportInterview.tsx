'use client';

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MutableRefObject,
  type Ref,
} from 'react';
import {
  Button,
  Choice,
  Facts,
  Field,
  Label,
  Outcome,
  Section,
  Verbatim,
  useFocusNext,
  useOutcome,
} from '@/components/ui';
import { MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { INTERVIEW_LANGUAGES, languageName, type InterviewLanguage } from '@/lib/i18n/languages';
import {
  DOCX_MIME_TYPE,
  MAX_DOCX_BYTES,
  extractDocxTranscript,
  hasOle2Magic,
  hasZipMagic,
  isDocxFileName,
} from '@/lib/import/docx';
import {
  MAX_SOURCE_LABEL_CHARS,
  defaultSpeakerRoles,
  formatHintFromFileName,
  mergeImportedSegments,
  parseTranscriptSource,
  type ParseTranscriptResult,
  type SpeakerMapping,
  type SpeakerRole,
  type TranscriptFormat,
  type TranscriptSegment,
} from '@/lib/import/parseTranscript';
import type { ImportInterviewTurnInput, InterviewListItem } from '@/lib/storage/methods';
import type { InterviewsPort } from './port';
import { S } from './strings';

export { defaultSpeakerRoles };

const SAMPLE_PREVIEW_CHARS = 88;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]+/g;
const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;
const BATCH_READ_CONCURRENCY = 4;
const TRANSCRIPT_FILE_ACCEPT = [
  '.vtt',
  '.srt',
  '.md',
  '.markdown',
  '.txt',
  '.docx',
  '.json',
  '.jsonl',
  'text/vtt',
  'text/plain',
  'text/markdown',
  DOCX_MIME_TYPE,
  'application/json',
].join(',');

type AfterImport = 'none' | 'reading';

const SPEAKER_ROLE_OPTIONS: readonly { value: SpeakerRole; label: string }[] = [
  { value: 'interviewer', label: S.import.roles.interviewer },
  { value: 'participant', label: S.import.roles.participant },
  { value: 'omit', label: S.import.roles.omit },
];

const AFTER_IMPORT_OPTIONS: readonly { value: AfterImport; label: string }[] = [
  { value: 'none', label: S.import.afterImportOptions.none },
  { value: 'reading', label: S.import.afterImportOptions.reading },
];

export type ImportCompleted = {
  interview: InterviewListItem;
  reading: 'none' | 'requested' | { status: 'limited'; retryAfterSeconds: number } | 'failed';
};

export interface ImportInterviewProps {
  studyId: string;
  defaultLanguage: InterviewLanguage;
  port: Pick<InterviewsPort, 'importInterview' | 'requestReading'>;
  fileInputRef?: Ref<HTMLInputElement>;
  onImported: (completed: ImportCompleted | readonly ImportCompleted[]) => void;
  onPartialImported?: (completed: readonly ImportCompleted[]) => void;
  onAmbiguous?: () => void;
  onCancel: () => void;
}

export type MappedImportTurnsResult =
  | { ok: true; turns: ImportInterviewTurnInput[]; participantTurns: number }
  | { ok: false; error: string };

type BatchFileItem =
  | {
      id: string;
      fileName: string;
      readable: true;
      rawText: string;
      formatHint: TranscriptFormat | undefined;
      parsed: ParseTranscriptResult;
      docxParsed: ParseTranscriptResult | null;
      sourceLabel: string;
      hasEmbeddedSourceLabel: boolean;
    }
  | {
      id: string;
      fileName: string;
      readable: false;
      readError: string;
      formatHint: TranscriptFormat | undefined;
      sourceLabel: string;
      hasEmbeddedSourceLabel: false;
    };

interface BatchFileEvaluation {
  item: BatchFileItem;
  mapped: MappedImportTurnsResult | null;
  error: string | undefined;
}

type FocusTarget =
  | { kind: 'remove'; id: string }
  | { kind: 'file' }
  | { kind: 'textarea' };

function createRoleRecord(): Record<string, SpeakerRole> {
  return Object.create(null) as Record<string, SpeakerRole>;
}

function setOwnRole(target: Record<string, SpeakerRole>, speaker: string, role: SpeakerRole): void {
  Object.defineProperty(target, speaker, {
    value: role,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function hasOwnRole(record: Readonly<Record<string, SpeakerRole>>, speaker: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, speaker);
}

function truncateUtf16Safe(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 0) return '';
  const last = value.charCodeAt(maxChars - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    return value.slice(0, maxChars - 1);
  }
  return value.slice(0, maxChars);
}

function cleanSingleLine(raw: string, maxChars: number): string {
  return truncateUtf16Safe(raw.replace(CONTROL_CHARS_RE, ' ').trim(), maxChars).trimEnd();
}

/**
 * Applies the researcher's speaker mapping while preserving original speaker
 * names on turns, joining adjacent cues appropriately for the source format,
 * and enforcing per-turn (`20,000`) and whole-transcript (`400,000`) UTF-16
 * character bounds.
 */
export function buildImportedTurns(
  segments: readonly TranscriptSegment[],
  mapping: SpeakerMapping,
  format?: TranscriptFormat,
): MappedImportTurnsResult {
  const merged = mergeImportedSegments(segments, mapping, { format });
  if (!merged.ok) return { ok: false, error: merged.error };
  if (merged.totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      error: S.import.transcriptTooLong(MAX_IMPORTED_TRANSCRIPT_CHARS, merged.totalChars),
    };
  }
  return {
    ok: true,
    turns: merged.turns.map((turn) => ({
      role: turn.role,
      speaker: turn.speaker,
      text: turn.text,
      ...(turn.offsetMs != null ? { offsetMs: turn.offsetMs } : {}),
    })),
    participantTurns: merged.participantTurns,
  };
}

type ReadTranscriptFileResult =
  | {
      ok: true;
      text: string;
      formatHint: TranscriptFormat | undefined;
      parsedOverride?: ParseTranscriptResult;
    }
  | { ok: false; error: string };

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('unreadable'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsArrayBuffer(blob);
  });
  return new Uint8Array(buffer);
}

async function readTranscriptFile(file: File): Promise<ReadTranscriptFileResult> {
  const docxByName = isDocxFileName(file.name);
  if (docxByName && file.size > MAX_DOCX_BYTES) {
    return { ok: false, error: 'Word document exceeds the 4 MiB size limit.' };
  }

  if (!docxByName && file.size > MAX_DOCX_BYTES) {
    let header: Uint8Array;
    try {
      header = typeof file.slice === 'function'
        ? await readBlobBytes(file.slice(0, 4))
        : new Uint8Array(0);
    } catch {
      return { ok: false, error: S.import.fileUnreadable };
    }
    if (hasOle2Magic(header)) {
      const extracted = await extractDocxTranscript(header);
      return { ok: false, error: extracted.ok ? S.import.fileUnreadable : extracted.error };
    }
    if (hasZipMagic(header)) {
      return { ok: false, error: 'Word document exceeds the 4 MiB size limit.' };
    }
    if (file.size > MAX_TEXT_FILE_BYTES) {
      return { ok: false, error: 'Transcript file exceeds the 8 MiB size limit.' };
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = await readBlobBytes(file);
  } catch {
    return { ok: false, error: S.import.fileUnreadable };
  }

  if (docxByName || hasZipMagic(bytes) || hasOle2Magic(bytes)) {
    const extracted = await extractDocxTranscript(bytes);
    if (!extracted.ok) return { ok: false, error: extracted.error };
    return {
      ok: true,
      text: extracted.text,
      formatHint: undefined,
      parsedOverride: extracted.parsed,
    };
  }

  if (bytes.byteLength > MAX_TEXT_FILE_BYTES) {
    return { ok: false, error: 'Transcript file exceeds the 8 MiB size limit.' };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text, formatHint: formatHintFromFileName(file.name) };
  } catch {
    return { ok: false, error: S.import.fileUnreadable };
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    for (;;) {
      const current = nextIndex;
      if (current >= items.length) return;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function summarizePartialReadings(committed: readonly ImportCompleted[]): string | null {
  let requestedCount = 0;
  let failedCount = 0;
  let limitedCount = 0;
  let retryAfterSeconds = 0;

  for (const item of committed) {
    if (item.reading === 'requested') {
      requestedCount += 1;
    } else if (item.reading === 'failed') {
      failedCount += 1;
    } else if (item.reading !== 'none') {
      limitedCount += 1;
      if (retryAfterSeconds === 0) retryAfterSeconds = item.reading.retryAfterSeconds;
    }
  }

  if (limitedCount > 0) {
    return S.import.batchStoppedReadingLimited(requestedCount, limitedCount + failedCount, retryAfterSeconds);
  }
  if (failedCount > 0) {
    return S.import.batchStoppedReadingFailed(requestedCount, failedCount);
  }
  if (requestedCount > 0) {
    return S.import.batchStoppedReadingsRequested(requestedCount);
  }
  return null;
}

function parseConductedDate(raw: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return { ok: false, error: S.import.conductedInvalid };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    Number.isNaN(date.getTime())
    || date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) {
    return { ok: false, error: S.import.conductedInvalid };
  }
  return { ok: true, value: date.getTime() };
}

function samplePreview(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= SAMPLE_PREVIEW_CHARS) return oneLine;
  return `${oneLine.slice(0, SAMPLE_PREVIEW_CHARS).trimEnd()}…`;
}

export function ImportInterview({
  studyId,
  defaultLanguage,
  port,
  fileInputRef,
  onImported,
  onPartialImported,
  onAmbiguous,
  onCancel,
}: ImportInterviewProps) {
  const [rawText, setRawText] = useState('');
  const [formatHint, setFormatHint] = useState<TranscriptFormat | undefined>(undefined);
  const [docxParsed, setDocxParsed] = useState<ParseTranscriptResult | null>(null);
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [batchFiles, setBatchFiles] = useState<BatchFileItem[]>([]);
  const [overrides, setOverrides] = useState<Record<string, SpeakerRole>>(() => createRoleRecord());
  const [language, setLanguage] = useState<InterviewLanguage>(defaultLanguage);
  const [sourceLabel, setSourceLabel] = useState('');
  const [conductedDate, setConductedDate] = useState('');
  const [afterImport, setAfterImport] = useState<AfterImport>('none');
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);

  const { said, say, clear: clearSaid, ref: saidRef } = useOutcome<{ words: string; failed: true }>();
  const importKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const batchKeyMapRef = useRef<Map<string, { signature: string; key: string }>>(new Map());
  const sourceLabelEditedRef = useRef(false);
  const selectionSeqRef = useRef(0);
  const batchIdSeqRef = useRef(0);

  const internalFileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const removeButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const assignFileInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      internalFileInputRef.current = node;
      if (typeof fileInputRef === 'function') {
        fileInputRef(node);
      } else if (fileInputRef && 'current' in fileInputRef) {
        (fileInputRef as MutableRefObject<HTMLInputElement | null>).current = node;
      }
    },
    [fileInputRef],
  );

  const focusNext = useFocusNext((target: FocusTarget) => {
    if (target.kind === 'remove') return removeButtonRefs.current.get(target.id);
    if (target.kind === 'file') return internalFileInputRef.current;
    return textareaRef.current;
  });

  const batchMode = batchFiles.length > 0;

  const parsed = useMemo(() => {
    if (batchMode || rawText.trim() === '') return null;
    if (docxParsed !== null) return docxParsed;
    return parseTranscriptSource(rawText, formatHint ? { formatHint } : undefined);
  }, [batchMode, rawText, formatHint, docxParsed]);

  const { activeSpeakers, speakerStats } = useMemo(() => {
    const stats = new Map<string, { count: number; fileCount: number; sample: string }>();
    if (batchMode) {
      const speakers: string[] = [];
      const seenFiles = new Map<string, Set<string>>();
      for (const item of batchFiles) {
        if (!item.readable || !item.parsed.ok) continue;
        for (const segment of item.parsed.segments) {
          const existing = stats.get(segment.speaker);
          const preview = samplePreview(segment.text);
          if (existing) {
            existing.count += 1;
            if (!existing.sample && preview) existing.sample = preview;
            const files = seenFiles.get(segment.speaker);
            if (files && !files.has(item.id)) {
              files.add(item.id);
              existing.fileCount = files.size;
            }
          } else {
            speakers.push(segment.speaker);
            seenFiles.set(segment.speaker, new Set([item.id]));
            stats.set(segment.speaker, { count: 1, fileCount: 1, sample: preview });
          }
        }
      }
      return { activeSpeakers: speakers, speakerStats: stats };
    }

    if (!parsed || !parsed.ok) {
      return { activeSpeakers: [] as string[], speakerStats: stats };
    }
    for (const segment of parsed.segments) {
      const existing = stats.get(segment.speaker);
      const preview = samplePreview(segment.text);
      if (existing) {
        existing.count += 1;
        if (!existing.sample && preview) existing.sample = preview;
      } else {
        stats.set(segment.speaker, { count: 1, fileCount: 1, sample: preview });
      }
    }
    return { activeSpeakers: parsed.speakers, speakerStats: stats };
  }, [batchMode, batchFiles, parsed]);

  const effectiveMapping = useMemo<Record<string, SpeakerRole>>(() => {
    const out = createRoleRecord();
    if (activeSpeakers.length === 0) return out;
    const defaults = defaultSpeakerRoles(activeSpeakers);
    for (const speaker of activeSpeakers) {
      const role = hasOwnRole(overrides, speaker)
        ? overrides[speaker]
        : hasOwnRole(defaults, speaker)
          ? defaults[speaker]
          : 'participant';
      setOwnRole(out, speaker, role);
    }
    return out;
  }, [activeSpeakers, overrides]);

  const freezeEffectiveMapping = useCallback((): Record<string, SpeakerRole> => {
    const frozen = createRoleRecord();
    for (const key of Object.keys(overrides)) {
      setOwnRole(frozen, key, overrides[key]);
    }
    for (const speaker of activeSpeakers) {
      if (hasOwnRole(effectiveMapping, speaker)) {
        setOwnRole(frozen, speaker, effectiveMapping[speaker]);
      }
    }
    return frozen;
  }, [overrides, activeSpeakers, effectiveMapping]);

  const mapped = useMemo(() => {
    if (batchMode || !parsed || !parsed.ok) return null;
    return buildImportedTurns(parsed.segments, effectiveMapping, parsed.format);
  }, [batchMode, parsed, effectiveMapping]);

  const batchEvaluations = useMemo<BatchFileEvaluation[]>(() => {
    if (!batchMode) return [];
    return batchFiles.map((item) => {
      if (!item.readable) {
        return { item, mapped: null, error: item.readError };
      }
      if (!item.parsed.ok) {
        return { item, mapped: null, error: item.parsed.error };
      }
      const itemMapped = buildImportedTurns(item.parsed.segments, effectiveMapping, item.parsed.format);
      if (!itemMapped.ok) {
        return { item, mapped: itemMapped, error: itemMapped.error };
      }
      return { item, mapped: itemMapped, error: undefined };
    });
  }, [batchMode, batchFiles, effectiveMapping]);

  const conducted = useMemo(() => parseConductedDate(conductedDate), [conductedDate]);

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;
    const seq = ++selectionSeqRef.current;
    clearSaid();
    setFileError(undefined);
    setLoadingFiles(true);

    try {
      if (files.length === 1) {
        const file = files[0];
        const read = await readTranscriptFile(file);
        if (seq !== selectionSeqRef.current) return;
        if (!read.ok) {
          batchKeyMapRef.current.clear();
          importKeyRef.current = null;
          setBatchFiles([]);
          setRawText('');
          setFormatHint(undefined);
          setDocxParsed(null);
          setOverrides(createRoleRecord());
          setFileError(read.error);
          return;
        }
        const parsedFile =
          read.parsedOverride
          ?? (read.text.trim() === ''
            ? null
            : parseTranscriptSource(read.text, read.formatHint ? { formatHint: read.formatHint } : undefined));
        const suggestedLabel = cleanSingleLine(
          parsedFile?.ok && parsedFile.sourceLabel ? parsedFile.sourceLabel : file.name,
          MAX_SOURCE_LABEL_CHARS,
        );
        batchKeyMapRef.current.clear();
        setBatchFiles([]);
        setFormatHint(read.formatHint);
        setDocxParsed(read.parsedOverride ?? null);
        setRawText(read.text);
        setOverrides(createRoleRecord());
        setSourceLabel((current) => {
          if (!sourceLabelEditedRef.current || current.trim() === '') {
            sourceLabelEditedRef.current = false;
            return suggestedLabel;
          }
          return current;
        });
        return;
      }

      const loaded = await mapWithConcurrency(
        files,
        BATCH_READ_CONCURRENCY,
        async (file): Promise<BatchFileItem | null> => {
          if (seq !== selectionSeqRef.current) return null;
          const id = `batch-file-${++batchIdSeqRef.current}`;
          const read = await readTranscriptFile(file);
          if (seq !== selectionSeqRef.current) return null;
          if (!read.ok) {
            return {
              id,
              fileName: file.name,
              readable: false,
              readError: read.error,
              formatHint: undefined,
              sourceLabel: cleanSingleLine(file.name, MAX_SOURCE_LABEL_CHARS),
              hasEmbeddedSourceLabel: false,
            };
          }
          const parsedFile =
            read.parsedOverride
            ?? parseTranscriptSource(
              read.text,
              read.formatHint ? { formatHint: read.formatHint } : undefined,
            );
          const embedded = parsedFile.ok ? parsedFile.sourceLabel : null;
          return {
            id,
            fileName: file.name,
            readable: true,
            rawText: read.text,
            formatHint: read.formatHint,
            parsed: parsedFile,
            docxParsed: read.parsedOverride ?? null,
            sourceLabel: cleanSingleLine(embedded ?? file.name, MAX_SOURCE_LABEL_CHARS),
            hasEmbeddedSourceLabel: embedded !== null,
          };
        },
      );

      if (seq !== selectionSeqRef.current) return;
      batchKeyMapRef.current.clear();
      importKeyRef.current = null;
      setRawText('');
      setFormatHint(undefined);
      setDocxParsed(null);
      setFileError(undefined);
      setConductedDate('');
      setOverrides(createRoleRecord());
      setBatchFiles(loaded.filter((item): item is BatchFileItem => item !== null));
    } finally {
      if (seq === selectionSeqRef.current) {
        setLoadingFiles(false);
      }
    }
  };

  const removeBatchFile = (id: string) => {
    const index = batchFiles.findIndex((item) => item.id === id);
    if (index === -1) return;
    selectionSeqRef.current += 1;
    setLoadingFiles(false);
    clearSaid();
    batchKeyMapRef.current.delete(id);
    const remaining = batchFiles.filter((item) => item.id !== id);

    if (remaining.length >= 2) {
      const nextTarget = remaining[Math.min(index, remaining.length - 1)];
      setOverrides(freezeEffectiveMapping());
      focusNext({ kind: 'remove', id: nextTarget.id });
      setBatchFiles(remaining);
      return;
    }

    focusNext({ kind: 'file' });
    if (internalFileInputRef.current) internalFileInputRef.current.value = '';
    setBatchFiles([]);
    sourceLabelEditedRef.current = false;

    if (remaining.length === 1) {
      const [only] = remaining;
      setOverrides(freezeEffectiveMapping());
      importKeyRef.current = batchKeyMapRef.current.get(only.id) ?? null;
      batchKeyMapRef.current.delete(only.id);
      setFormatHint(only.formatHint);
      setDocxParsed(only.readable ? only.docxParsed : null);
      setRawText(only.readable ? only.rawText : '');
      setFileError(only.readable ? undefined : only.readError);
      setSourceLabel(only.sourceLabel);
    } else {
      setOverrides(createRoleRecord());
      importKeyRef.current = null;
      setFormatHint(undefined);
      setDocxParsed(null);
      setRawText('');
      setFileError(undefined);
      setSourceLabel('');
    }
  };

  const clearBatch = () => {
    selectionSeqRef.current += 1;
    setLoadingFiles(false);
    clearSaid();
    batchKeyMapRef.current.clear();
    importKeyRef.current = null;
    if (internalFileInputRef.current) internalFileInputRef.current.value = '';
    focusNext({ kind: 'textarea' });
    setBatchFiles([]);
    setRawText('');
    setFormatHint(undefined);
    setDocxParsed(null);
    setFileError(undefined);
    setOverrides(createRoleRecord());
    sourceLabelEditedRef.current = false;
    setSourceLabel('');
  };

  const onTextChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    selectionSeqRef.current += 1;
    setLoadingFiles(false);
    clearSaid();
    setFileError(undefined);
    setFormatHint(undefined);
    setDocxParsed(null);
    setRawText(event.target.value);
  };

  const setRoleFor = (speaker: string, role: SpeakerRole) => {
    clearSaid();
    setOverrides((current) => {
      const next = createRoleRecord();
      for (const key of Object.keys(current)) {
        setOwnRole(next, key, current[key]);
      }
      setOwnRole(next, speaker, role);
      return next;
    });
  };

  const parseError = !batchMode && parsed && !parsed.ok ? parsed.error : undefined;
  const mappingError = !batchMode && mapped && !mapped.ok ? mapped.error : undefined;
  const canSubmit = !loadingFiles && (
    batchMode
      ? batchEvaluations.length > 0 && batchEvaluations.every((entry) => entry.error === undefined && entry.mapped?.ok)
      : !fileError && Boolean(parsed?.ok && mapped?.ok && conducted.ok)
  );

  const submitSingle = async () => {
    if (busy || !parsed?.ok || !mapped?.ok || !conducted.ok) return;

    const cleanedSource = cleanSingleLine(sourceLabel, MAX_SOURCE_LABEL_CHARS);
    const normalizedSource = cleanedSource.length > 0 ? cleanedSource : null;
    const signature = JSON.stringify({
      language,
      conductedAt: conducted.value,
      sourceLabel: normalizedSource,
      turns: mapped.turns,
    });
    if (!importKeyRef.current || importKeyRef.current.signature !== signature) {
      importKeyRef.current = { signature, key: crypto.randomUUID() };
    }
    const idempotencyKey = importKeyRef.current.key;

    setBusy(true);
    clearSaid();
    const reply = await port.importInterview({
      studyId,
      idempotencyKey,
      language,
      turns: mapped.turns,
      conductedAt: conducted.value,
      sourceLabel: normalizedSource,
    });

    if (reply.status === 'imported') {
      importKeyRef.current = null;
      let readingOutcome: ImportCompleted['reading'] = 'none';
      if (afterImport === 'reading') {
        const readingReply = await port.requestReading({
          interviewId: reply.interview.id,
          expectedGeneration: 0,
          idempotencyKey: crypto.randomUUID(),
        });
        if (readingReply.status === 'accepted' || readingReply.status === 'existing') {
          readingOutcome = 'requested';
        } else if (readingReply.status === 'limited') {
          readingOutcome = { status: 'limited', retryAfterSeconds: readingReply.retryAfterSeconds };
        } else {
          readingOutcome = 'failed';
        }
      }
      setBusy(false);
      onImported({ interview: reply.interview, reading: readingOutcome });
      return;
    }

    setBusy(false);
    if (reply.status === 'ambiguous') {
      onAmbiguous?.();
      say({ words: S.import.unconfirmed, failed: true });
      return;
    }
    if (reply.status === 'unavailable') {
      say({ words: S.import.reply.unavailable, failed: true });
      return;
    }
    importKeyRef.current = null;
    if (reply.status === 'key-reused') {
      say({ words: S.import.keyReused, failed: true });
      return;
    }
    say({ words: S.import.reply[reply.status], failed: true });
  };

  const submitBatch = async () => {
    if (busy || loadingFiles || !batchMode) return;

    const batchMappingSnapshot = freezeEffectiveMapping();
    const readyItems: Array<{
      item: BatchFileItem;
      turns: ImportInterviewTurnInput[];
      normalizedSource: string | null;
      idempotencyKey: string;
    }> = [];

    for (const entry of batchEvaluations) {
      if (entry.error || !entry.mapped?.ok) return;
      const normalizedSource = entry.item.sourceLabel.length > 0 ? entry.item.sourceLabel : null;
      const signature = JSON.stringify({
        language,
        conductedAt: null,
        sourceLabel: normalizedSource,
        turns: entry.mapped.turns,
      });
      const cached = batchKeyMapRef.current.get(entry.item.id);
      const idempotencyKey =
        cached && cached.signature === signature ? cached.key : crypto.randomUUID();
      if (!cached || cached.signature !== signature) {
        batchKeyMapRef.current.set(entry.item.id, { signature, key: idempotencyKey });
      }
      readyItems.push({
        item: entry.item,
        turns: entry.mapped.turns,
        normalizedSource,
        idempotencyKey,
      });
    }

    if (readyItems.length === 0) return;

    setBusy(true);
    clearSaid();

    const committed: ImportCompleted[] = [];
    const committedIds = new Set<string>();
    let readingLimited: { retryAfterSeconds: number } | null = null;

    for (let index = 0; index < readyItems.length; index += 1) {
      const current = readyItems[index];
      setBatchProgress({ current: index + 1, total: readyItems.length });

      const reply = await port.importInterview({
        studyId,
        idempotencyKey: current.idempotencyKey,
        language,
        turns: current.turns,
        conductedAt: null,
        sourceLabel: current.normalizedSource,
      });

      if (reply.status === 'imported') {
        batchKeyMapRef.current.delete(current.item.id);
        let readingOutcome: ImportCompleted['reading'] = 'none';
        if (afterImport === 'reading') {
          if (readingLimited !== null) {
            readingOutcome = { status: 'limited', retryAfterSeconds: readingLimited.retryAfterSeconds };
          } else {
            const readingReply = await port.requestReading({
              interviewId: reply.interview.id,
              expectedGeneration: 0,
              idempotencyKey: crypto.randomUUID(),
            });
            if (readingReply.status === 'accepted' || readingReply.status === 'existing') {
              readingOutcome = 'requested';
            } else if (readingReply.status === 'limited') {
              readingLimited = { retryAfterSeconds: readingReply.retryAfterSeconds };
              readingOutcome = { status: 'limited', retryAfterSeconds: readingReply.retryAfterSeconds };
            } else {
              readingOutcome = 'failed';
            }
          }
        }
        committed.push({ interview: reply.interview, reading: readingOutcome });
        committedIds.add(current.item.id);
        continue;
      }

      if (reply.status !== 'ambiguous' && reply.status !== 'unavailable') {
        batchKeyMapRef.current.delete(current.item.id);
      }
      if (committed.length > 0) {
        onPartialImported?.(committed);
        setOverrides(batchMappingSnapshot);
        setBatchFiles((existing) => existing.filter((entry) => !committedIds.has(entry.id)));
      }
      if (reply.status === 'ambiguous') {
        onAmbiguous?.();
      }
      setBusy(false);
      setBatchProgress(null);
      const baseStopped = S.import.batchStopped(
        committed.length,
        current.item.fileName,
        S.import.batchReason[reply.status],
      );
      const readingNote = summarizePartialReadings(committed);
      say({
        words: readingNote ? `${baseStopped} ${readingNote}` : baseStopped,
        failed: true,
      });
      return;
    }

    setBusy(false);
    setBatchProgress(null);
    onImported(committed);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || loadingFiles) return;
    if (batchMode) {
      await submitBatch();
    } else {
      await submitSingle();
    }
  };

  const submitLabel = batchMode ? S.import.submitBatch(batchFiles.length) : S.import.submit;
  const pendingLabel = busy
    ? batchProgress
      ? S.import.submittingBatch(batchProgress.current, batchProgress.total)
      : S.import.submitting
    : false;

  return (
    <Section id="import-transcript" title={S.import.title} intro={S.import.intro} className="mb-8 max-w-measure">
      <form
        onSubmit={(event) => void submit(event)}
        className="space-y-5 motion-safe:animate-settle"
      >
        <Field label={S.import.file} hint={S.import.fileHint} error={fileError}>
          <input
            ref={assignFileInputRef}
            type="file"
            multiple
            disabled={busy}
            accept={TRANSCRIPT_FILE_ACCEPT}
            onChange={(event) => void onFileChange(event)}
          />
        </Field>

        {batchMode ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Label>{S.import.selectedFiles}</Label>
                <Facts items={[S.import.filesCount(batchFiles.length)]} />
              </div>
              <Button type="button" variant="text" disabled={busy} onClick={clearBatch}>
                {S.import.usePastedText}
              </Button>
            </div>
            <ul aria-label={S.import.selectedFiles} className="space-y-4">
              {batchEvaluations.map((entry) => (
                <li key={entry.item.id} className="space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                    <span className="font-sans text-body font-bold text-ink-900">{entry.item.fileName}</span>
                    <Button
                      ref={(node) => {
                        if (node) removeButtonRefs.current.set(entry.item.id, node);
                        else removeButtonRefs.current.delete(entry.item.id);
                      }}
                      type="button"
                      variant="text"
                      disabled={busy}
                      aria-label={S.import.removeFileLabel(entry.item.fileName)}
                      onClick={() => removeBatchFile(entry.item.id)}
                    >
                      {S.import.removeFile}
                    </Button>
                  </div>
                  {entry.error ? (
                    <p className="font-sans text-meta font-bold text-error">
                      {entry.error}
                    </p>
                  ) : entry.mapped?.ok ? (
                    <Facts
                      items={[
                        S.import.summary(entry.mapped.turns.length, entry.mapped.participantTurns),
                        entry.item.hasEmbeddedSourceLabel && entry.item.sourceLabel !== entry.item.fileName
                          ? entry.item.sourceLabel
                          : null,
                      ]}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Field label={S.import.text} hint={S.import.textHint} error={parseError}>
            <textarea
              ref={textareaRef}
              rows={7}
              value={rawText}
              placeholder={S.import.textPlaceholder}
              onChange={onTextChange}
            />
          </Field>
        )}

        {activeSpeakers.length > 0 ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <Label>{S.import.speakersHeading}</Label>
              {!batchMode && mapped?.ok ? (
                <Facts items={[S.import.summary(mapped.turns.length, mapped.participantTurns)]} />
              ) : null}
            </div>
            <ul aria-label={S.import.speakersHeading} className="space-y-4">
              {activeSpeakers.map((speaker) => {
                const stat = speakerStats.get(speaker);
                return (
                  <li key={speaker} className="space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                      <span className="font-sans text-body font-bold text-ink-900">{speaker}</span>
                      {stat ? (
                        <Facts
                          items={[
                            S.import.turns(stat.count),
                            stat.fileCount > 1 ? S.import.filesCount(stat.fileCount) : null,
                          ]}
                        />
                      ) : null}
                    </div>
                    {stat?.sample ? (
                      <Verbatim size="prose" className="text-ink-700">
                        {stat.sample}
                      </Verbatim>
                    ) : null}
                    <Choice
                      legend={S.import.roleFor(speaker)}
                      hideLegend
                      value={hasOwnRole(effectiveMapping, speaker) ? effectiveMapping[speaker] : 'participant'}
                      options={SPEAKER_ROLE_OPTIONS}
                      onChange={(next) => setRoleFor(speaker, next)}
                    />
                  </li>
                );
              })}
            </ul>
            {mappingError ? (
              <p role="status" className="font-sans text-meta font-bold text-error">
                {mappingError}
              </p>
            ) : null}
          </div>
        ) : null}

        <Field label={S.import.language}>
          <select
            value={language}
            onChange={(event) => {
              clearSaid();
              setLanguage(event.target.value as InterviewLanguage);
            }}
          >
            {INTERVIEW_LANGUAGES.map((code) => (
              <option key={code} value={code}>
                {languageName(code)}
              </option>
            ))}
          </select>
        </Field>

        {!batchMode ? (
          <>
            <Field label={S.import.sourceLabel} hint={S.import.sourceHint}>
              <input
                type="text"
                value={sourceLabel}
                maxLength={MAX_SOURCE_LABEL_CHARS}
                autoComplete="off"
                onChange={(event) => {
                  clearSaid();
                  sourceLabelEditedRef.current = event.target.value.trim() !== '';
                  setSourceLabel(event.target.value);
                }}
              />
            </Field>

            <Field
              label={S.import.conductedAt}
              hint={S.import.conductedHint}
              error={conducted.ok ? undefined : conducted.error}
            >
              <input
                type="date"
                value={conductedDate}
                onChange={(event) => {
                  clearSaid();
                  setConductedDate(event.target.value);
                }}
              />
            </Field>
          </>
        ) : null}

        <Choice
          legend={S.import.afterImport}
          value={afterImport}
          options={AFTER_IMPORT_OPTIONS}
          onChange={(next) => {
            clearSaid();
            setAfterImport(next);
          }}
        />

        {said ? (
          <Outcome ref={saidRef} failed={said.failed}>
            {said.words}
          </Outcome>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1">
          <Button
            type="submit"
            variant="primary"
            disabled={!canSubmit}
            pending={pendingLabel}
          >
            {submitLabel}
          </Button>
          <Button type="button" disabled={busy} onClick={onCancel}>
            {S.import.cancel}
          </Button>
        </div>
      </form>
    </Section>
  );
}
