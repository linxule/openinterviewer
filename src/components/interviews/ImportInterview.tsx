'use client';

import { useMemo, useRef, useState, type ChangeEvent, type FormEvent, type Ref } from 'react';
import { Button, Choice, Facts, Field, Label, Outcome, Section, Verbatim, useOutcome } from '@/components/ui';
import { MAX_IMPORTED_TRANSCRIPT_CHARS } from '@/lib/conversation/types';
import { INTERVIEW_LANGUAGES, languageName, type InterviewLanguage } from '@/lib/i18n/languages';
import {
  mergeImportedSegments,
  parseTranscriptSource,
  type SpeakerMapping,
  type SpeakerRole,
  type TranscriptFormat,
  type TranscriptSegment,
} from '@/lib/import/parseTranscript';
import type { ImportInterviewTurnInput, InterviewListItem } from '@/lib/storage/methods';
import type { InterviewsPort } from './port';
import { S } from './strings';

const MAX_SOURCE_LABEL_CHARS = 500;
const SAMPLE_PREVIEW_CHARS = 88;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]+/g;

const INTERVIEWER_LABEL_RE =
  /^(?:interviewer|researcher|moderator|facilitator|host|question|q|访谈者|采访者|主持人|研究员|enquêteur|enquêtrice|intervieweur|intervieweuse|entrevistador|entrevistadora|インタビュアー|질문자|진행자)(?:[\s#_-]*\d+)?$/i;
const PARTICIPANT_LABEL_RE =
  /^(?:participant|respondent|interviewee|guest|answer|a|p|受访者|参与者|被访者|interviewé|interviewée|entrevistado|entrevistada|参加者|回答者|참여자|응답자)(?:[\s#_-]*\d+)?$/i;
const OMIT_LABEL_RE =
  /^(?:system|note|notes|transcriber|narrator)(?:[\s#_-]*\d+)?$/i;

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
  onImported: (completed: ImportCompleted) => void;
  onAmbiguous?: () => void;
  onCancel: () => void;
}

/** Smart default role assignments for detected speakers in order of first appearance. */
export function defaultSpeakerRoles(speakers: readonly string[]): Record<string, SpeakerRole> {
  const assigned: Record<string, SpeakerRole> = {};
  const unmatched: string[] = [];

  for (const speaker of speakers) {
    const trimmed = speaker.trim();
    if (OMIT_LABEL_RE.test(trimmed)) assigned[speaker] = 'omit';
    else if (INTERVIEWER_LABEL_RE.test(trimmed)) assigned[speaker] = 'interviewer';
    else if (PARTICIPANT_LABEL_RE.test(trimmed)) assigned[speaker] = 'participant';
    else unmatched.push(speaker);
  }

  if (unmatched.length === 0) return assigned;

  const hasInterviewer = Object.values(assigned).includes('interviewer');
  const hasParticipant = Object.values(assigned).includes('participant');

  if (speakers.length === 1) {
    assigned[unmatched[0]] = 'participant';
    return assigned;
  }

  for (let index = 0; index < unmatched.length; index += 1) {
    const speaker = unmatched[index];
    if (!hasInterviewer && !hasParticipant) {
      assigned[speaker] = index === 0 ? 'interviewer' : 'participant';
    } else if (hasInterviewer) {
      assigned[speaker] = 'participant';
    } else {
      assigned[speaker] = index === 0 ? 'interviewer' : 'participant';
    }
  }
  return assigned;
}

export type MappedImportTurnsResult =
  | { ok: true; turns: ImportInterviewTurnInput[]; participantTurns: number }
  | { ok: false; error: string };

function cleanSingleLine(raw: string, maxChars: number): string {
  return raw.replace(CONTROL_CHARS_RE, ' ').trim().slice(0, maxChars);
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

function formatHintFromFileName(fileName: string): TranscriptFormat | undefined {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.srt')) return 'srt';
  if (lower.endsWith('.jsonl')) return 'jsonl';
  if (lower.endsWith('.json')) return 'json';
  return undefined;
}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsText(file);
  });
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
  onAmbiguous,
  onCancel,
}: ImportInterviewProps) {
  const [rawText, setRawText] = useState('');
  const [formatHint, setFormatHint] = useState<TranscriptFormat | undefined>(undefined);
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const [overrides, setOverrides] = useState<Record<string, SpeakerRole>>({});
  const [language, setLanguage] = useState<InterviewLanguage>(defaultLanguage);
  const [sourceLabel, setSourceLabel] = useState('');
  const [conductedDate, setConductedDate] = useState('');
  const [afterImport, setAfterImport] = useState<AfterImport>('none');
  const [busy, setBusy] = useState(false);

  const { said, say, clear: clearSaid, ref: saidRef } = useOutcome<{ words: string; failed: true }>();
  const importKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const parsed = useMemo(() => {
    if (rawText.trim() === '') return null;
    return parseTranscriptSource(rawText, formatHint ? { formatHint } : undefined);
  }, [rawText, formatHint]);

  const speakerStats = useMemo(() => {
    if (!parsed || !parsed.ok) return new Map<string, { count: number; sample: string }>();
    const stats = new Map<string, { count: number; sample: string }>();
    for (const segment of parsed.segments) {
      const existing = stats.get(segment.speaker);
      if (existing) existing.count += 1;
      else stats.set(segment.speaker, { count: 1, sample: samplePreview(segment.text) });
    }
    return stats;
  }, [parsed]);

  const effectiveMapping = useMemo<Record<string, SpeakerRole>>(() => {
    if (!parsed || !parsed.ok) return {};
    const defaults = defaultSpeakerRoles(parsed.speakers);
    const out: Record<string, SpeakerRole> = {};
    for (const speaker of parsed.speakers) {
      out[speaker] = Object.prototype.hasOwnProperty.call(overrides, speaker) ? overrides[speaker] : defaults[speaker];
    }
    return out;
  }, [parsed, overrides]);

  const mapped = useMemo(() => {
    if (!parsed || !parsed.ok) return null;
    return buildImportedTurns(parsed.segments, effectiveMapping, parsed.format);
  }, [parsed, effectiveMapping]);

  const conducted = useMemo(() => parseConductedDate(conductedDate), [conductedDate]);

  const onFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    clearSaid();
    setFileError(undefined);
    try {
      const contents = await readFileText(file);
      setFormatHint(formatHintFromFileName(file.name));
      setRawText(contents);
      setOverrides({});
      setSourceLabel((current) => (current.trim() === '' ? cleanSingleLine(file.name, MAX_SOURCE_LABEL_CHARS) : current));
    } catch {
      setFileError(S.import.fileUnreadable);
    }
  };

  const onTextChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    clearSaid();
    setFormatHint(undefined);
    setRawText(event.target.value);
  };

  const setRoleFor = (speaker: string, role: SpeakerRole) => {
    clearSaid();
    setOverrides((current) => ({ ...current, [speaker]: role }));
  };

  const parseError = parsed && !parsed.ok ? parsed.error : undefined;
  const mappingError = mapped && !mapped.ok ? mapped.error : undefined;
  const ready = Boolean(parsed?.ok && mapped?.ok && conducted.ok && !busy);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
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
    importKeyRef.current = null;
    if (reply.status === 'key-reused') {
      say({ words: S.import.keyReused, failed: true });
      return;
    }
    say({ words: S.import.reply[reply.status], failed: true });
  };

  return (
    <Section id="import-transcript" title={S.import.title} intro={S.import.intro} className="mb-8 max-w-measure">
      <form
        onSubmit={(event) => void submit(event)}
        className="space-y-5 border-l-2 border-ink-900 py-1 pl-4 motion-safe:animate-settle"
      >
        <Field label={S.import.file} hint={S.import.fileHint} error={fileError}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".vtt,.srt,.md,.txt,.json,.jsonl,text/vtt,text/plain,text/markdown,application/json"
            onChange={(event) => void onFileChange(event)}
          />
        </Field>

        <Field label={S.import.text} hint={S.import.textHint} error={parseError}>
          <textarea
            rows={7}
            value={rawText}
            placeholder={S.import.textPlaceholder}
            onChange={onTextChange}
          />
        </Field>

        {parsed?.ok ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <Label>{S.import.speakersHeading}</Label>
              {mapped?.ok ? (
                <Facts items={[S.import.summary(mapped.turns.length, mapped.participantTurns)]} />
              ) : null}
            </div>
            <ul aria-label={S.import.speakersHeading} className="space-y-4">
              {parsed.speakers.map((speaker) => {
                const stat = speakerStats.get(speaker);
                return (
                  <li key={speaker} className="space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                      <span className="font-sans text-body font-bold text-ink-900">{speaker}</span>
                      {stat ? <Facts items={[S.import.turns(stat.count)]} /> : null}
                    </div>
                    {stat?.sample ? (
                      <Verbatim size="prose" className="text-ink-700">
                        {stat.sample}
                      </Verbatim>
                    ) : null}
                    <Choice
                      legend={S.import.roleFor(speaker)}
                      hideLegend
                      value={effectiveMapping[speaker] ?? 'participant'}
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

        <Field label={S.import.sourceLabel} hint={S.import.sourceHint}>
          <input
            type="text"
            value={sourceLabel}
            maxLength={MAX_SOURCE_LABEL_CHARS}
            autoComplete="off"
            onChange={(event) => {
              clearSaid();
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
            disabled={!ready}
            pending={busy && S.import.submitting}
          >
            {S.import.submit}
          </Button>
          <Button type="button" disabled={busy} onClick={onCancel}>
            {S.import.cancel}
          </Button>
        </div>
      </form>
    </Section>
  );
}
