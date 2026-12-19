#!/usr/bin/env node
// Local BYOK audio diarization & transcript import CLI for OpenInterviewer.
//
// Transcribes and diarizes local interview audio with the researcher's own
// Gemini or OpenAI API key, writes a clean diarized JSON file for the browser
// importer (--out), previews detected speakers and offsets (--dry-run), or
// pushes directly into an OpenInterviewer study via /mcp (--import).
//
// Zero extra npm dependencies: uses Node built-ins plus dynamic imports of
// `@google/genai` and `openai` already installed in the repository.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-transcribe-diarize';
export const OPENAI_AUDIO_CHAT_MODEL = 'gpt-audio-1.5';
export const OPENAI_DIARIZE_SUNSET_ISO = '2027-02-26';
export const OPENAI_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_ANSWER_CHARS = 20_000;
export const MAX_IMPORTED_TRANSCRIPT_CHARS = 400_000;
export const MAX_SOURCE_LABEL_CHARS = 500;
export const MAX_SPEAKER_LABEL_CHARS = 200;

export const INTERVIEW_LANGUAGES = Object.freeze(['en', 'zh', 'fr', 'ja', 'ko', 'es']);
export const SPEAKER_ROLES = Object.freeze(['interviewer', 'participant', 'omit']);
export const SUPPORTED_PROVIDERS = Object.freeze(['gemini', 'openai']);

export const SUPPORTED_AUDIO_MIME_TYPES = Object.freeze({
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.mp4': 'audio/mp4',
});

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]+/g;
const CUE_TIMING_RE =
  /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})[ \t]*-->[ \t]*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})(?:[ \t]+.*)?$/;
const VOICE_OPEN_TAG_RE = /<v(?:\.[^ \t>]+)*[ \t]+([^>]+)>/gi;
const COMPACT_JWS_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

const SECRET_CLI_FLAGS = new Set([
  '--token',
  '--access-token',
  '--jwt',
  '--api-key',
  '--gemini-api-key',
  '--openai-api-key',
  '--client-secret',
]);

export const USAGE = `Usage: node scripts/transcribe-import.mjs [audio-file] [options]

Inputs (provide exactly one)
  <audio-file>                Raw audio file (${Object.keys(SUPPORTED_AUDIO_MIME_TYPES).join(', ')})
  --input-transcript <path>   Pre-diarized JSON, JSONL, WebVTT (.vtt), or SubRip (.srt)
                              (skips paid audio transcription)

Transcription options (audio input only)
  --provider <gemini|openai>  Transcription provider (defaults to gemini when GEMINI_API_KEY
                              is set, else openai when OPENAI_API_KEY is set)
  --model <modelId>           Override provider model
                              (defaults: gemini=${DEFAULT_GEMINI_MODEL}, openai=${DEFAULT_OPENAI_MODEL})
                              Note: OpenAI ${DEFAULT_OPENAI_MODEL} has an announced sunset / shutdown
                              date of February 26, 2027 (${OPENAI_DIARIZE_SUNSET_ISO}). After that date (or
                              today), pass --provider openai --model ${OPENAI_AUDIO_CHAT_MODEL} with a WAV
                              or MP3 file to transcribe via OpenAI chat input_audio into diarized JSON.

Output & import modes
  --dry-run                   Print detected speakers, turn counts, offsets, and sample turns
                              without pushing to OpenInterviewer
  --out <file.json>           Write diarized JSON ({ sourceLabel, turns }) ready to drag into
                              the browser "Import transcript" form (no CLI auth needed)
  --import                    Import directly into an OpenInterviewer study via /mcp

Import options (required with --import unless --dry-run is set)
  --url <https://host>        OpenInterviewer installation base URL
  --study <studyId>           Target study ID
  --language <code>           One of: ${INTERVIEW_LANGUAGES.join(', ')}
  --map <spec>                Speaker mapping, e.g. "Speaker 1=interviewer,Speaker 2=participant"
                              Roles: interviewer, participant, omit (flag may be repeated)
  --conducted-at <ISO-date>   Optional date conducted (YYYY-MM-DD or full ISO-8601 timestamp)
  --source <label>            Optional source note (transcriber provenance is appended for audio)

Authentication for --import (personal researcher Cloudflare Access JWT only)
  OI_ACCESS_TOKEN             Environment variable holding your personal Access JWT
  --token-stdin               Read your personal Access JWT from stdin
  --use-cloudflared           Fetch a personal Access JWT via \`cloudflared access token -app <url>\`
  Note: Never pass tokens as CLI flags. Service-token pairs (CF_ACCESS_CLIENT_ID /
        CF_ACCESS_CLIENT_SECRET) are rejected because /mcp requires a personal researcher JWT.

Privacy & Data Flow
  Local BYOK transcription calls the provider directly from the researcher's machine
  (Google Gemini API or OpenAI API), bypassing OpenInterviewer's Worker and AI Gateway.
  For Gemini, uploaded audio files are always deleted from Google's File API in a finally
  block immediately after transcription finishes or fails.
`;

// ---------- Recording offset timestamps (from src/lib/import/timestamps.ts) ----------

async function loadTimestamps() {
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    if (warning?.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
    if (warning?.name === 'ExperimentalWarning' && /type stripping/i.test(String(warning.message))) return;
    for (const listener of listeners) listener(warning);
  });
  try {
    return await import('../src/lib/import/timestamps.ts');
  } finally {
    await new Promise((resolve) => process.nextTick(resolve));
    process.removeAllListeners('warning');
    for (const listener of listeners) process.on('warning', listener);
  }
}

export const {
  MAX_RECORDING_OFFSET_MS,
  formatRecordingOffset,
  isValidRecordingOffsetMs,
  millisToRecordingOffsetMs,
  parseRecordingTimestampMs,
  secondsToRecordingOffsetMs,
} = await loadTimestamps();

// ---------- Helpers & Validation ----------

function cleanSingleLine(raw, maxChars) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS_RE, ' ').trim().slice(0, maxChars);
}

function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function mimeTypeForAudioPath(filePath) {
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  const mimeType = SUPPORTED_AUDIO_MIME_TYPES[ext];
  if (!mimeType) {
    throw new Error(
      `Unsupported audio extension "${ext || '(none)'}". Supported formats: ${Object.keys(SUPPORTED_AUDIO_MIME_TYPES).join(', ')}.`,
    );
  }
  return mimeType;
}

export function normalizeInstallationUrl(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('--url must be an https:// installation URL (or http://localhost for local dev).');
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid --url "${raw}". Provide a full installation URL such as https://interviews.example.org.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('--url must not contain embedded credentials.');
  }
  const isLoopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error(`--url must use https:// (received ${parsed.protocol}//${parsed.host}).`);
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '/mcp') {
    throw new Error(`--url should be the installation origin (e.g. ${parsed.origin}), not a sub-path.`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error('--url must not include query parameters or fragments.');
  }
  return parsed.origin;
}

export function parseConductedAt(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const trimmed = String(raw).trim();

  const dateOnly = ISO_DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
    if (
      Number.isNaN(date.getTime()) ||
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      throw new Error(`Invalid --conducted-at date "${raw}". Use YYYY-MM-DD or ISO-8601 with timezone.`);
    }
    return date.getTime();
  }

  if (!ISO_DATETIME_RE.test(trimmed)) {
    throw new Error(
      `Invalid --conducted-at value "${raw}". Use YYYY-MM-DD (e.g. 2026-12-18) or full ISO-8601 with timezone (e.g. 2026-12-18T14:30:00Z).`,
    );
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid --conducted-at timestamp "${raw}".`);
  }
  return parsed;
}

export function parseSpeakerMapSpec(specs) {
  const list = Array.isArray(specs) ? specs : typeof specs === 'string' ? [specs] : [];
  const mapping = {};
  for (const rawSpec of list) {
    if (typeof rawSpec !== 'string') continue;
    for (const part of rawSpec.split(',')) {
      const entry = part.trim();
      if (!entry) continue;
      const eqIdx = entry.lastIndexOf('=');
      if (eqIdx <= 0) {
        throw new Error(
          `Invalid --map entry "${entry}". Expected "Speaker Name=interviewer|participant|omit".`,
        );
      }
      const speaker = entry.slice(0, eqIdx).trim();
      const role = entry.slice(eqIdx + 1).trim().toLowerCase();
      if (!speaker) {
        throw new Error(`Invalid --map entry "${entry}": speaker label cannot be empty.`);
      }
      if (!SPEAKER_ROLES.includes(role)) {
        throw new Error(
          `Invalid role "${role}" for speaker "${speaker}". Allowed roles: ${SPEAKER_ROLES.join(', ')}.`,
        );
      }
      if (Object.hasOwn(mapping, speaker) && mapping[speaker] !== role) {
        throw new Error(
          `Conflicting --map roles for speaker "${speaker}": "${mapping[speaker]}" vs "${role}".`,
        );
      }
      mapping[speaker] = role;
    }
  }
  return mapping;
}

/**
 * @param {string | undefined} explicitProvider
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveDefaultProvider(explicitProvider, env = process.env) {
  if (explicitProvider !== undefined) {
    const normalized = String(explicitProvider).trim().toLowerCase();
    if (!SUPPORTED_PROVIDERS.includes(normalized)) {
      throw new Error(
        `Unsupported --provider "${explicitProvider}". Choose one of: ${SUPPORTED_PROVIDERS.join(', ')}.`,
      );
    }
    return normalized;
  }
  if (typeof env?.GEMINI_API_KEY === 'string' && env.GEMINI_API_KEY.trim().length > 0) {
    return 'gemini';
  }
  if (typeof env?.OPENAI_API_KEY === 'string' && env.OPENAI_API_KEY.trim().length > 0) {
    return 'openai';
  }
  return 'gemini';
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 */
export function parseCliArgs(argv, env = process.env) {
  for (const token of argv) {
    const flagName = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;
    if (SECRET_CLI_FLAGS.has(flagName)) {
      throw new Error(
        `Never pass credentials via CLI flag (${flagName}) where they can leak in process listings. ` +
          `Use OI_ACCESS_TOKEN, --token-stdin, or --use-cloudflared (and GEMINI_API_KEY / OPENAI_API_KEY in env for providers).`,
      );
    }
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        provider: { type: 'string' },
        model: { type: 'string' },
        'input-transcript': { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        out: { type: 'string' },
        import: { type: 'boolean', default: false },
        url: { type: 'string' },
        study: { type: 'string' },
        language: { type: 'string' },
        map: { type: 'string', multiple: true },
        'conducted-at': { type: 'string' },
        source: { type: 'string' },
        'token-stdin': { type: 'boolean', default: false },
        'use-cloudflared': { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }

  const { values, positionals } = parsed;
  if (values.help) {
    return { help: true };
  }

  if (positionals.length > 1) {
    throw new Error(`Expected at most one audio file path, got ${positionals.length}.`);
  }

  const audioPath = positionals[0] ?? null;
  const inputTranscriptPath = values['input-transcript'] ?? null;

  if (audioPath && inputTranscriptPath) {
    throw new Error('Provide either an audio file OR --input-transcript, not both.');
  }
  if (!audioPath && !inputTranscriptPath) {
    throw new Error('Provide an audio file path or --input-transcript <path>. Run with --help for usage.');
  }

  const audioMimeType = audioPath ? mimeTypeForAudioPath(audioPath) : null;
  const provider = audioPath ? resolveDefaultProvider(values.provider, env) : null;
  const model = audioPath
    ? (values.model?.trim() || (provider === 'openai' ? DEFAULT_OPENAI_MODEL : DEFAULT_GEMINI_MODEL))
    : null;

  if (values.language !== undefined && !INTERVIEW_LANGUAGES.includes(values.language)) {
    throw new Error(
      `Unsupported --language "${values.language}". Allowed values: ${INTERVIEW_LANGUAGES.join(', ')}.`,
    );
  }

  const speakerMapping = values.map ? parseSpeakerMapSpec(values.map) : null;
  const conductedAt = parseConductedAt(values['conducted-at']);
  const customSource = values.source !== undefined ? cleanSingleLine(values.source, MAX_SOURCE_LABEL_CHARS) : null;

  if (values['token-stdin'] && values['use-cloudflared']) {
    throw new Error('Choose either --token-stdin or --use-cloudflared, not both.');
  }

  const doImport = Boolean(values.import) && !values['dry-run'];
  const doDryRun = Boolean(values['dry-run']) || (!values.out && !values.import);

  let installationUrl = null;
  if (values.url !== undefined) {
    installationUrl = normalizeInstallationUrl(values.url);
  }

  if (values.import) {
    if (!values.language) {
      throw new Error('--import requires --language <en|zh|fr|ja|ko|es>.');
    }
    if (!speakerMapping || Object.keys(speakerMapping).length === 0) {
      throw new Error('--import requires --map "Speaker 1=interviewer,Speaker 2=participant".');
    }
    if (doImport) {
      if (!installationUrl) {
        throw new Error('--import requires --url <https://installation>.');
      }
      if (!values.study || values.study.trim().length === 0) {
        throw new Error('--import requires --study <studyId>.');
      }
    }
  }

  return {
    help: false,
    audioPath,
    audioMimeType,
    inputTranscriptPath,
    provider,
    model,
    dryRun: doDryRun,
    outPath: values.out ?? null,
    importMode: Boolean(values.import),
    shouldPush: doImport,
    installationUrl,
    studyId: values.study?.trim() ?? null,
    language: values.language ?? null,
    speakerMapping,
    conductedAt,
    customSource: customSource && customSource.length > 0 ? customSource : null,
    tokenStdin: Boolean(values['token-stdin']),
    useCloudflared: Boolean(values['use-cloudflared']),
  };
}

// ---------- Pre-diarized transcript parsing (JSON / JSONL / VTT / SRT) ----------

const JSON_MS_FIELDS = ['offsetMs', 'offset_ms', 'start_ms', 'startMs'];
const JSON_START_FIELDS = ['start', 'startTime', 'start_time'];
const JSON_TIMESTAMP_FIELDS = ['timestamp', 'time'];

function extractJsonTiming(record) {
  let timestamp = null;
  for (const key of JSON_TIMESTAMP_FIELDS) {
    const raw = record[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      timestamp = raw.trim();
      break;
    }
  }

  let offsetMs = null;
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

function normalizeJsonTurn(record) {
  if (!isPlainRecord(record)) {
    throw new Error('Transcript JSON entries must be objects.');
  }
  let speaker;
  if (record.speaker !== undefined && record.speaker !== null) {
    if (typeof record.speaker !== 'string' || record.speaker.trim().length === 0) {
      throw new Error('Each turn object must carry a non-empty "speaker" or "role" string.');
    }
    speaker = record.speaker.trim();
  } else if (record.role !== undefined && record.role !== null) {
    if (typeof record.role !== 'string' || record.role.trim().length === 0) {
      throw new Error('Each turn object must carry a non-empty "speaker" or "role" string.');
    }
    speaker = record.role.trim();
  } else {
    speaker = 'Unknown';
  }

  const rawText =
    typeof record.text === 'string'
      ? record.text
      : typeof record.content === 'string'
        ? record.content
        : null;
  if (rawText === null) {
    throw new Error('Each turn object must carry a "text" or "content" string.');
  }

  const text = rawText.trim();
  if (!text) return null;
  const { timestamp, offsetMs } = extractJsonTiming(record);
  return { speaker, text, timestamp, offsetMs };
}

function extractJsonList(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (isPlainRecord(parsed)) {
    for (const key of ['turns', 'messages', 'utterances', 'segments']) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
    if ('speaker' in parsed || 'role' in parsed) return [parsed];
  }
  throw new Error(
    'Transcript JSON must be an array of turn objects or an object with a "turns", "messages", "utterances", or "segments" array.',
  );
}

function decodeHtmlEntities(input) {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function cleanCueText(input) {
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

function extractCaptionSpeakerPrefix(line) {
  const candidate = line.replace(/^[-–—][ \t]+/, '').trim();
  const match = /^([^:\uFF1A\n]{1,64})(?::|\uFF1A)[ \t]*(.*)$/.exec(candidate);
  if (!match) return null;
  const speaker = match[1].trim();
  if (!speaker || /^\d+(?::\d+)*$/.test(speaker) || /^(?:https?|ftp)$/i.test(speaker)) return null;
  return { speaker, text: match[2].trim() };
}

function appendCaptionCue(payload, timestamp, state, out) {
  const offsetMs = parseRecordingTimestampMs(timestamp);
  VOICE_OPEN_TAG_RE.lastIndex = 0;
  const tags = [];
  let match;
  while ((match = VOICE_OPEN_TAG_RE.exec(payload)) !== null) {
    tags.push({ start: match.index, contentStart: match.index + match[0].length, rawSpeaker: match[1] });
  }

  if (tags.length > 0) {
    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i];
      const end = i + 1 < tags.length ? tags[i + 1].start : payload.length;
      const speaker = cleanCueText(tag.rawSpeaker) || 'Unknown';
      state.currentSpeaker = speaker;
      const text = cleanCueText(payload.slice(tag.contentStart, end).replace(/<\/v>/gi, ''));
      if (text) out.push({ speaker, text, timestamp, offsetMs });
    }
    return;
  }

  const cleaned = cleanCueText(payload);
  if (!cleaned) return;
  let activeSpeaker = null;
  let buffer = [];
  const flush = () => {
    if (activeSpeaker !== null && buffer.length > 0) {
      const text = buffer.join('\n').trim();
      if (text) out.push({ speaker: activeSpeaker, text, timestamp, offsetMs });
    }
    buffer = [];
  };
  for (const line of cleaned.split('\n')) {
    const prefixed = extractCaptionSpeakerPrefix(line);
    if (prefixed) {
      flush();
      activeSpeaker = prefixed.speaker;
      state.currentSpeaker = prefixed.speaker;
      if (prefixed.text) buffer.push(prefixed.text);
    } else {
      if (activeSpeaker === null) activeSpeaker = state.currentSpeaker ?? 'Unknown';
      buffer.push(line);
    }
  }
  flush();
}

function parseVttOrSrt(normalized, format) {
  const lines = normalized.replace(/^[ \t]+$/gm, '').split('\n');
  const out = [];
  const state = { currentSpeaker: null };

  if (format === 'vtt') {
    const blocks = normalized.replace(/^[ \t]+$/gm, '').trim().split(/\n{2,}/);
    if (blocks.length === 0 || !/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(blocks[0])) {
      throw new Error('WebVTT input must begin with a WEBVTT header.');
    }
    for (let i = 1; i < blocks.length; i += 1) {
      const block = blocks[i].trim();
      if (!block || /^(?:NOTE|STYLE|REGION)(?:[ \t\n]|$)/.test(block)) continue;
      const blockLines = block.split('\n');
      const timingIdx = blockLines.findIndex((l) => CUE_TIMING_RE.test(l.trim()));
      if (timingIdx === -1) continue;
      const timingMatch = CUE_TIMING_RE.exec(blockLines[timingIdx].trim());
      if (!timingMatch) continue;
      const payload = blockLines.slice(timingIdx + 1).join('\n').trim();
      if (payload) appendCaptionCue(payload, timingMatch[1], state, out);
    }
  } else {
    const timingIndices = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (CUE_TIMING_RE.test(lines[i].trim())) timingIndices.push(i);
    }
    if (timingIndices.length === 0) {
      throw new Error('SubRip input contains no valid cue timing lines.');
    }
    for (let k = 0; k < timingIndices.length; k += 1) {
      const idx = timingIndices[k];
      const timingMatch = CUE_TIMING_RE.exec(lines[idx].trim());
      if (!timingMatch) continue;
      let end = k + 1 < timingIndices.length ? timingIndices[k + 1] : lines.length;
      if (k + 1 < timingIndices.length && end - 1 > idx && /^\d+$/.test(lines[end - 1].trim())) {
        end -= 1;
      }
      const payload = lines.slice(idx + 1, end).join('\n').trim();
      if (payload) appendCaptionCue(payload, timingMatch[1], state, out);
    }
  }

  if (out.length === 0) {
    throw new Error(`No speaker turns with text were found in the ${format.toUpperCase()} transcript.`);
  }
  return out;
}

export function parsePreDiarizedTranscript(rawText, filePath = '') {
  const normalized = String(rawText ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmed = normalized.trim();
  if (!trimmed) {
    throw new Error('Input transcript is empty.');
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.vtt' || /^WEBVTT(?:[ \t\n]|$)/.test(trimmed)) {
    return { format: 'vtt', fileSourceLabel: null, segments: parseVttOrSrt(normalized, 'vtt') };
  }
  if (
    ext === '.srt' ||
    /^(?:\d+[ \t]*\n)?\d{1,2}:\d{2}:\d{2}[,.]\d{3}[ \t]*-->[ \t]*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/.test(
      trimmed,
    )
  ) {
    return { format: 'srt', fileSourceLabel: null, segments: parseVttOrSrt(normalized, 'srt') };
  }

  if (ext === '.jsonl') {
    const lines = trimmed
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const segments = [];
    for (let i = 0; i < lines.length; i += 1) {
      let parsed;
      try {
        parsed = JSON.parse(lines[i]);
      } catch {
        throw new Error(`Input JSONL line ${i + 1} is not valid JSON.`);
      }
      for (const entry of extractJsonList(parsed)) {
        const turn = normalizeJsonTurn(entry);
        if (turn) segments.push(turn);
      }
    }
    if (segments.length === 0) throw new Error('No speaker turns with text were found in the JSONL transcript.');
    return { format: 'jsonl', fileSourceLabel: null, segments };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Retry as JSONL when multiple JSON object lines are present.
    const lines = trimmed
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length >= 2 && lines[0].startsWith('{')) {
      return parsePreDiarizedTranscript(trimmed, 'transcript.jsonl');
    }
    throw new Error(
      `Unable to parse pre-diarized transcript "${filePath || '(input)'}". Supported formats: JSON, JSONL, WebVTT (.vtt), SubRip (.srt).`,
    );
  }

  const fileSourceLabel =
    isPlainRecord(parsed) && typeof parsed.sourceLabel === 'string' && parsed.sourceLabel.trim().length > 0
      ? cleanSingleLine(parsed.sourceLabel, MAX_SOURCE_LABEL_CHARS)
      : null;

  const segments = [];
  for (const entry of extractJsonList(parsed)) {
    const turn = normalizeJsonTurn(entry);
    if (turn) segments.push(turn);
  }
  if (segments.length === 0) {
    throw new Error('No speaker turns with text were found in the JSON transcript.');
  }
  return { format: 'json', fileSourceLabel, segments };
}

// ---------- Gemini BYOK Diarization ----------

export const GEMINI_DIARIZATION_SCHEMA = Object.freeze({
  type: 'array',
  items: {
    type: 'object',
    properties: {
      speaker: {
        type: 'string',
        description:
          'Consistent speaker label such as "Speaker 1", "Speaker 2", or a name spoken in the recording.',
      },
      timestamp: {
        type: 'string',
        description:
          'Recording start offset in MM:SS or HH:MM:SS format starting from "00:00" (e.g. "00:00", "04:18", "1:02:05").',
      },
      text: {
        type: 'string',
        description:
          'Verbatim transcript of what the speaker said in the original spoken language without translation or paraphrasing.',
      },
    },
    required: ['speaker', 'timestamp', 'text'],
    additionalProperties: false,
  },
});

export function buildGeminiDiarizationRequest({
  fileUri,
  mimeType,
  model = DEFAULT_GEMINI_MODEL,
  language,
}) {
  const languageNote = language
    ? ` The interview is primarily in language code "${language}", though speakers may code-switch; keep every utterance verbatim in its original spoken language.`
    : ' Keep every utterance verbatim in its original spoken language without translating, summarizing, or cleaning up wording.';

  return {
    model,
    contents: [
      {
        role: 'user',
        parts: [
          { fileData: { fileUri, mimeType } },
          {
            text:
              'Transcribe and diarize this interview audio recording into a JSON array of chronological utterances.' +
              languageNote +
              ' Assign consistent speaker labels ("Speaker 1", "Speaker 2", etc.).' +
              ' For each utterance, set "timestamp" to the recording offset from the start in MM:SS or HH:MM:SS format (starting at "00:00"), "speaker" to the speaker label, and "text" to the exact verbatim words.' +
              ' Omit silent pauses; do not merge distinct speakers.',
          },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseJsonSchema: GEMINI_DIARIZATION_SCHEMA,
      temperature: 0,
    },
  };
}

function parseDiarizedJsonText(rawText, providerLabel) {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error(`${providerLabel} returned an empty transcription response.`);
  }
  const trimmed = rawText.trim();
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.search(/[\[{]/);
    const end = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
    if (start === -1 || end <= start) {
      throw new Error(`${providerLabel} returned malformed JSON for diarized utterances.`);
    }
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      throw new Error(`${providerLabel} returned malformed JSON for diarized utterances.`);
    }
  }
  const list = extractJsonList(parsed);
  const segments = [];
  for (const item of list) {
    const turn = normalizeJsonTurn(item);
    if (turn) segments.push(turn);
  }
  if (segments.length === 0) {
    throw new Error(`${providerLabel} transcription contained no non-empty speaker utterances.`);
  }
  return segments;
}

export function parseGeminiDiarizationResponse(rawText) {
  return parseDiarizedJsonText(rawText, 'Gemini');
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{
 *   audioPath: string;
 *   mimeType: string;
 *   apiKey?: string;
 *   model?: string;
 *   language?: string;
 *   client?: any;
 *   sleep?: (ms: number) => Promise<void>;
 *   maxPollAttempts?: number;
 *   pollIntervalMs?: number;
 *   stderr?: { write?: (chunk: string) => unknown };
 * }} options
 */
export async function transcribeWithGemini({
  audioPath,
  mimeType,
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  language,
  client,
  sleep = defaultSleep,
  maxPollAttempts = 60,
  pollIntervalMs = 2000,
  stderr = process.stderr,
}) {
  let ai = client;
  if (!ai) {
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!key) {
      throw new Error('GEMINI_API_KEY is required when transcribing with --provider gemini.');
    }
    const { GoogleGenAI } = await import('@google/genai');
    ai = new GoogleGenAI({ apiKey: key, vertexai: false });
  }

  const uploaded = await ai.files.upload({
    file: audioPath,
    config: { mimeType },
  });

  try {
    let file = uploaded;
    let attempts = 0;
    while (file?.state === 'PROCESSING' && file?.name && typeof ai.files.get === 'function') {
      if (attempts >= maxPollAttempts) {
        throw new Error(`Gemini file processing timed out for ${file.name}.`);
      }
      await sleep(pollIntervalMs);
      file = await ai.files.get({ name: file.name });
      attempts += 1;
    }

    if (file?.state === 'FAILED') {
      const detail = file?.error?.message ? `: ${file.error.message}` : '';
      throw new Error(`Gemini failed to process uploaded audio file${detail}.`);
    }
    if (!file?.uri) {
      throw new Error('Gemini file upload did not return a file URI.');
    }

    const request = buildGeminiDiarizationRequest({
      fileUri: file.uri,
      mimeType: file.mimeType || mimeType,
      model,
      language,
    });
    const response = await ai.models.generateContent(request);
    const segments = parseGeminiDiarizationResponse(response?.text ?? '');
    const servedModel =
      typeof response?.modelVersion === 'string' && response.modelVersion.trim().length > 0
        ? response.modelVersion.trim()
        : null;

    return {
      provider: 'gemini',
      requestedModel: model,
      servedModel,
      segments,
    };
  } finally {
    if (uploaded?.name) {
      try {
        await ai.files.delete({ name: uploaded.name });
      } catch (deleteError) {
        const detail = deleteError instanceof Error ? deleteError.message : String(deleteError);
        stderr?.write?.(`Warning: failed to delete uploaded Gemini file ${uploaded.name}: ${detail}\n`);
      }
    }
  }
}

// ---------- OpenAI BYOK Diarization ----------

export function assertOpenAIAudioSize(sizeBytes, filePath = 'audio file') {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new Error(`Unable to determine size of ${filePath}.`);
  }
  if (sizeBytes === 0) {
    throw new Error(`Audio file is empty: ${filePath}.`);
  }
  if (sizeBytes > OPENAI_MAX_AUDIO_BYTES) {
    const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Audio file (${sizeMb} MB) exceeds OpenAI's 25 MB upload limit (${OPENAI_MAX_AUDIO_BYTES} bytes). ` +
        `Compress or split the recording before retrying, or use --provider gemini.`,
    );
  }
}

/**
 * @param {{
 *   file: unknown;
 *   model?: string;
 *   language?: string;
 * }} options
 */
export function buildOpenAIDiarizationRequest({
  file,
  model = DEFAULT_OPENAI_MODEL,
  language,
}) {
  // gpt-4o-transcribe-diarize requires response_format='diarized_json' and
  // chunking_strategy='auto', and does NOT support `prompt` or `timestamp_granularities`.
  const request = {
    file,
    model,
    response_format: 'diarized_json',
    chunking_strategy: 'auto',
  };
  if (language) {
    request.language = language;
  }
  return request;
}

export function parseOpenAIDiarizationResponse(response) {
  if (!isPlainRecord(response) || !Array.isArray(response.segments)) {
    throw new Error('OpenAI diarization response did not include a "segments" array.');
  }
  const segments = [];
  for (const item of response.segments) {
    const turn = normalizeJsonTurn(item);
    if (turn) segments.push(turn);
  }
  if (segments.length === 0) {
    throw new Error('OpenAI diarization response contained no non-empty speaker segments.');
  }
  return segments;
}

/**
 * @param {{ base64Audio: string; mimeType: string; model?: string; language?: string }} options
 */
export function buildOpenAIAudioChatRequest({
  base64Audio,
  mimeType,
  model = OPENAI_AUDIO_CHAT_MODEL,
  language,
}) {
  const format =
    mimeType === 'audio/wav' ? 'wav' : mimeType === 'audio/mpeg' || mimeType === 'audio/mp3' ? 'mp3' : null;
  if (!format) {
    throw new Error(
      `--model ${model} reads WAV or MP3 audio via input_audio (received "${mimeType}"). ` +
        `Convert the recording to WAV or MP3, or use --model ${DEFAULT_OPENAI_MODEL}.`,
    );
  }
  const languageNote = language
    ? ` The interview is primarily in language code "${language}", though speakers may code-switch; keep every utterance verbatim in its original spoken language.`
    : ' Keep every utterance verbatim in its original spoken language without translating, summarizing, or cleaning up wording.';

  return {
    model,
    store: false,
    modalities: ['text'],
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'You transcribe and diarize interview audio into JSON utterances with exact verbatim speaker text.',
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text:
              'Transcribe and diarize this interview audio recording into JSON of the form {"turns": [...]} with one chronological utterance per item.' +
              languageNote +
              ' Assign consistent speaker labels ("Speaker 1", "Speaker 2", etc.).' +
              ' Each item must be a JSON object with "speaker" (speaker label), "timestamp" (recording start offset from "00:00" in MM:SS or HH:MM:SS format), and "text" (exact verbatim words).' +
              ' Omit silent pauses; do not merge distinct speakers; output JSON only.',
          },
          { type: 'input_audio', input_audio: { data: base64Audio, format } },
        ],
      },
    ],
  };
}

export function parseOpenAIAudioChatResponse(response) {
  if (!isPlainRecord(response) || !Array.isArray(response.choices)) {
    throw new Error('OpenAI audio chat response did not include a choices array.');
  }
  const content = response.choices[0]?.message?.content;
  return parseDiarizedJsonText(content, 'OpenAI audio chat');
}

/**
 * @param {{
 *   audioPath: string;
 *   mimeType: string;
 *   fileSizeBytes?: number;
 *   audioBytes?: Uint8Array;
 *   apiKey?: string;
 *   model?: string;
 *   language?: string;
 *   client?: any;
 *   toFileImpl?: (bytes: Uint8Array, name: string, options?: { type?: string }) => Promise<unknown>;
 * }} options
 */
export async function transcribeWithOpenAI({
  audioPath,
  mimeType,
  fileSizeBytes,
  audioBytes,
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  language,
  client,
  toFileImpl,
}) {
  const resolvedSize =
    typeof fileSizeBytes === 'number'
      ? fileSizeBytes
      : audioBytes
        ? audioBytes.byteLength
        : (await stat(audioPath)).size;

  // Fail fast before opening or uploading if the file exceeds OpenAI's 25 MB cap.
  assertOpenAIAudioSize(resolvedSize, audioPath);

  let openaiClient = client;
  if (!openaiClient) {
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!key) {
      throw new Error('OPENAI_API_KEY is required when transcribing with --provider openai.');
    }
    const openaiModule = await import('openai');
    const OpenAI = openaiModule.default ?? openaiModule.OpenAI;
    openaiClient = new OpenAI({ apiKey: key, maxRetries: 0 });
  }

  const bytes = audioBytes ?? (await readFile(audioPath));

  if (model === OPENAI_AUDIO_CHAT_MODEL) {
    const request = buildOpenAIAudioChatRequest({
      base64Audio: Buffer.from(bytes).toString('base64'),
      mimeType,
      model,
      language,
    });
    const response = await openaiClient.chat.completions.create(request);
    const segments = parseOpenAIAudioChatResponse(response);
    const servedModel =
      typeof response?.model === 'string' && response.model.trim().length > 0
        ? response.model.trim()
        : null;

    return {
      provider: 'openai',
      requestedModel: model,
      servedModel,
      segments,
    };
  }

  let makeUploadFile = toFileImpl;
  if (!makeUploadFile) {
    const openaiModule = await import('openai');
    makeUploadFile = openaiModule.toFile;
  }
  const uploadFile = await makeUploadFile(bytes, path.basename(audioPath), { type: mimeType });
  const request = buildOpenAIDiarizationRequest({ file: uploadFile, model, language });
  const response = await openaiClient.audio.transcriptions.create(request);
  const segments = parseOpenAIDiarizationResponse(response);
  const servedModel =
    typeof response?.model === 'string' && response.model.trim().length > 0
      ? response.model.trim()
      : null;

  return {
    provider: 'openai',
    requestedModel: model,
    servedModel,
    segments,
  };
}

// ---------- Speaker Mapping, Provenance, Dry-run & Idempotency ----------

/**
 * @param {{
 *   customSource?: string | null;
 *   inputPath?: string | null;
 *   fileSourceLabel?: string | null;
 *   transcription?: { provider: string; requestedModel?: string | null; servedModel?: string | null } | null;
 * }} options
 */
export function buildSourceLabel({ customSource, inputPath, fileSourceLabel, transcription }) {
  const base =
    cleanSingleLine(customSource ?? '', MAX_SOURCE_LABEL_CHARS) ||
    cleanSingleLine(fileSourceLabel ?? '', MAX_SOURCE_LABEL_CHARS) ||
    (inputPath ? cleanSingleLine(path.basename(inputPath), MAX_SOURCE_LABEL_CHARS) : '');

  if (!transcription) {
    return base || null;
  }

  const requested = cleanSingleLine(transcription.requestedModel ?? '', MAX_SOURCE_LABEL_CHARS);
  const served = cleanSingleLine(transcription.servedModel ?? '', MAX_SOURCE_LABEL_CHARS);
  const modelLabel =
    requested && served && served !== requested
      ? `${requested}, served ${served}`
      : requested || served;
  const attribution = cleanSingleLine(
    `transcribed by ${transcription.provider}:${modelLabel}`,
    MAX_SOURCE_LABEL_CHARS,
  );
  if (!base) return attribution;

  const hasCustom = Boolean(customSource && customSource.trim().length > 0);
  const separator = hasCustom ? ' · ' : ' (';
  const suffix = hasCustom ? '' : ')';
  const maxBaseLen = Math.max(0, MAX_SOURCE_LABEL_CHARS - separator.length - attribution.length - suffix.length);
  const boundedBase = base.slice(0, maxBaseLen).trimEnd();
  if (!boundedBase) return attribution;
  return `${boundedBase}${separator}${attribution}${suffix}`;
}

export function buildDiarizedOutput({ sourceLabel, segments }) {
  return {
    sourceLabel: sourceLabel ?? null,
    turns: segments.map((segment) => ({
      speaker: segment.speaker,
      timestamp: segment.timestamp ?? (segment.offsetMs != null ? formatRecordingOffset(segment.offsetMs) : null),
      offsetMs: segment.offsetMs ?? null,
      text: segment.text,
    })),
  };
}

export function mapAndMergeSegments(segments, mapping, options = {}) {
  const format = options.format ?? 'json';
  const separator = format === 'vtt' || format === 'srt' ? ' ' : '\n\n';
  const unmapped = [];
  const unmappedSeen = new Set();

  for (const segment of segments) {
    const role = Object.hasOwn(mapping, segment.speaker) ? mapping[segment.speaker] : undefined;
    if (!SPEAKER_ROLES.includes(role)) {
      if (!unmappedSeen.has(segment.speaker)) {
        unmappedSeen.add(segment.speaker);
        unmapped.push(segment.speaker);
      }
    }
  }
  if (unmapped.length > 0) {
    throw new Error(
      `Unmapped speaker(s): ${unmapped.map((s) => `"${s}"`).join(', ')}. Map every detected speaker to interviewer, participant, or omit via --map.`,
    );
  }

  const turns = [];
  let totalChars = 0;
  let participantTurns = 0;

  for (const segment of segments) {
    const role = mapping[segment.speaker];
    if (role === 'omit') continue;
    const text = segment.text.trim();
    if (!text) continue;
    if (text.length > MAX_ANSWER_CHARS) {
      throw new Error(
        `A turn from "${segment.speaker}" exceeds the ${MAX_ANSWER_CHARS}-character limit (${text.length} characters).`,
      );
    }

    const cleanedSpeaker = cleanSingleLine(segment.speaker, MAX_SPEAKER_LABEL_CHARS);
    const speaker = cleanedSpeaker.length > 0 ? cleanedSpeaker : null;
    const offsetMs =
      segment.offsetMs === null
        ? null
        : typeof segment.offsetMs === 'number'
          ? millisToRecordingOffsetMs(segment.offsetMs)
          : parseRecordingTimestampMs(segment.timestamp);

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

  for (const turn of turns) {
    totalChars += turn.text.length;
    if (turn.role === 'participant') participantTurns += 1;
  }

  if (participantTurns === 0) {
    throw new Error('Imported transcript must include at least one participant turn.');
  }
  if (totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) {
    throw new Error(
      `Mapped transcript has ${totalChars.toLocaleString()} characters, exceeding the ${MAX_IMPORTED_TRANSCRIPT_CHARS.toLocaleString()}-character limit.`,
    );
  }

  return { turns, participantTurns, totalChars };
}

export function computeImportIdempotencyKey({ audioSha256, speakerMapping, language }) {
  if (typeof audioSha256 !== 'string' || audioSha256.trim().length === 0) {
    throw new Error('audioSha256 is required to compute a deterministic idempotencyKey.');
  }
  const canonicalMapping = Object.keys(speakerMapping ?? {})
    .sort()
    .map((speaker) => [speaker, speakerMapping[speaker]]);
  return createHash('sha256')
    .update(
      JSON.stringify({
        audioSha256: audioSha256.trim().toLowerCase(),
        speakerMapping: canonicalMapping,
        language,
      }),
      'utf8',
    )
    .digest('hex');
}

/**
 * @param {{
 *   sourceLabel?: string | null;
 *   segments: Array<{ speaker: string; text: string; timestamp?: string | null; offsetMs?: number | null }>;
 *   mapping?: Record<string, string> | null;
 *   transcription?: { provider: string; requestedModel?: string | null; servedModel?: string | null } | null;
 * }} options
 */
export function formatDryRunSummary({ sourceLabel, segments, mapping, transcription }) {
  const lines = [];
  lines.push('Dry-run transcript summary');
  if (sourceLabel) lines.push(`  Source: ${sourceLabel}`);
  if (transcription) {
    const modelDesc =
      transcription.servedModel && transcription.requestedModel && transcription.servedModel !== transcription.requestedModel
        ? `${transcription.requestedModel} (served ${transcription.servedModel})`
        : transcription.requestedModel || transcription.servedModel;
    lines.push(`  Transcriber: ${transcription.provider}:${modelDesc}`);
  }

  const timedOffsets = segments
    .map((s) => s.offsetMs)
    .filter((v) => typeof v === 'number' && Number.isFinite(v));
  const spanLabel =
    timedOffsets.length > 0
      ? `${formatRecordingOffset(Math.min(...timedOffsets))} – ${formatRecordingOffset(Math.max(...timedOffsets))} (${timedOffsets.length}/${segments.length} timed)`
      : 'untimed';
  lines.push(`  Segments: ${segments.length} · Offsets: ${spanLabel}`);

  const bySpeaker = new Map();
  for (const seg of segments) {
    const existing = bySpeaker.get(seg.speaker);
    if (existing) existing.count += 1;
    else bySpeaker.set(seg.speaker, { count: 1, sample: seg.text.replace(/\s+/g, ' ').trim() });
  }

  lines.push('');
  lines.push('Detected speakers:');
  for (const [speaker, info] of bySpeaker) {
    const roleTag = mapping && Object.hasOwn(mapping, speaker) ? ` -> ${mapping[speaker]}` : '';
    const preview = info.sample.length > 72 ? `${info.sample.slice(0, 72).trimEnd()}…` : info.sample;
    lines.push(`  - ${speaker} (${info.count} ${info.count === 1 ? 'turn' : 'turns'}${roleTag}): ${preview}`);
  }

  lines.push('');
  lines.push('Sample turns:');
  for (const seg of segments.slice(0, 5)) {
    const offsetPrefix =
      typeof seg.offsetMs === 'number' ? `[${formatRecordingOffset(seg.offsetMs)}] ` : '';
    const oneLine = seg.text.replace(/\s+/g, ' ').trim();
    const snippet = oneLine.length > 100 ? `${oneLine.slice(0, 100).trimEnd()}…` : oneLine;
    lines.push(`  ${offsetPrefix}${seg.speaker}: ${snippet}`);
  }

  if (!mapping) {
    const suggested = [...bySpeaker.keys()]
      .map((name, idx) => `${name}=${idx === 0 ? 'interviewer' : 'participant'}`)
      .join(',');
    lines.push('');
    lines.push(`Example mapping flag: --map "${suggested}"`);
  }

  return `${lines.join('\n')}\n`;
}

// ---------- Cloudflare Access Personal JWT Auth & /mcp Client ----------

const SERVICE_TOKEN_REJECT_MESSAGE =
  '/mcp requires a personal researcher Cloudflare Access JWT, not a service-token pair (CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET). ' +
  'Set OI_ACCESS_TOKEN, pipe a personal JWT with --token-stdin, or pass --use-cloudflared.';

export function validatePersonalAccessToken(rawToken) {
  if (typeof rawToken !== 'string') {
    throw new Error('Missing personal researcher Cloudflare Access JWT.');
  }
  const trimmed = rawToken.trim();
  if (!trimmed) {
    throw new Error('Personal researcher Cloudflare Access JWT is empty.');
  }

  // Catch accidental service-token JSON payloads (like scripts/cloudflare/operator.mjs stdin)
  // or `client_id:client_secret` pairs before ever sending a request.
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (
        isPlainRecord(parsed) &&
        ('CF_ACCESS_CLIENT_ID' in parsed || 'CF_ACCESS_CLIENT_SECRET' in parsed)
      ) {
        throw new Error(SERVICE_TOKEN_REJECT_MESSAGE);
      }
    } catch (error) {
      if (error instanceof Error && error.message === SERVICE_TOKEN_REJECT_MESSAGE) throw error;
    }
    throw new Error('Expected a raw personal Cloudflare Access JWT string, not a JSON object.');
  }

  if (/CF_ACCESS_CLIENT_(?:ID|SECRET)/i.test(trimmed) || /^[^.\s]+:[^.\s]+$/.test(trimmed)) {
    throw new Error(SERVICE_TOKEN_REJECT_MESSAGE);
  }

  if (!COMPACT_JWS_RE.test(trimmed)) {
    throw new Error(
      'Invalid Cloudflare Access JWT format (expected a compact JWS with three dot-separated segments).',
    );
  }

  const payloadSegment = trimmed.split('.')[1];
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid Cloudflare Access JWT payload (unable to decode JSON claims).');
  }
  if (!isPlainRecord(claims)) {
    throw new Error('Invalid Cloudflare Access JWT payload.');
  }

  const hasCommonName = typeof claims.common_name === 'string' && claims.common_name.trim().length > 0;
  const hasEmail = typeof claims.email === 'string' && claims.email.trim().length > 0;
  if (hasCommonName && !hasEmail) {
    throw new Error(SERVICE_TOKEN_REJECT_MESSAGE);
  }

  return trimmed;
}

async function defaultReadStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function defaultRunCloudflared(installationUrl) {
  return execFileSync('cloudflared', ['access', 'token', '-app', installationUrl], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>;
 *   tokenStdin?: boolean;
 *   useCloudflared?: boolean;
 *   installationUrl?: string | null;
 *   readStdin?: () => Promise<string>;
 *   runCloudflared?: (installationUrl: string) => string | Promise<string>;
 * }} [options]
 */
export async function resolveAccessToken({
  env = process.env,
  tokenStdin = false,
  useCloudflared = false,
  installationUrl,
  readStdin = defaultReadStdin,
  runCloudflared = defaultRunCloudflared,
} = {}) {
  const hasServiceEnv = Boolean(
    (typeof env?.CF_ACCESS_CLIENT_ID === 'string' && env.CF_ACCESS_CLIENT_ID.trim()) ||
      (typeof env?.CF_ACCESS_CLIENT_SECRET === 'string' && env.CF_ACCESS_CLIENT_SECRET.trim()),
  );

  let raw = null;
  if (tokenStdin) {
    raw = await readStdin();
  } else if (useCloudflared) {
    if (!installationUrl) {
      throw new Error('--use-cloudflared requires --url <https://installation>.');
    }
    try {
      raw = await runCloudflared(installationUrl);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to obtain personal Access JWT from cloudflared: ${detail}. ` +
          `Run \`cloudflared access login ${installationUrl}\` first or set OI_ACCESS_TOKEN.`,
      );
    }
  } else if (typeof env?.OI_ACCESS_TOKEN === 'string' && env.OI_ACCESS_TOKEN.trim().length > 0) {
    raw = env.OI_ACCESS_TOKEN;
  } else if (hasServiceEnv) {
    throw new Error(SERVICE_TOKEN_REJECT_MESSAGE);
  } else {
    throw new Error(
      'No personal Cloudflare Access JWT provided. Set OI_ACCESS_TOKEN, pass --token-stdin, or pass --use-cloudflared.',
    );
  }

  return validatePersonalAccessToken(raw);
}

/**
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   idempotencyKey: string;
 *   language: string;
 *   turns: Array<{ role: 'interviewer' | 'participant'; text: string; speaker?: string | null; offsetMs?: number | null }>;
 *   conductedAt?: number | null;
 *   sourceLabel?: string | null;
 * }} options
 */
export function buildMcpImportRequest({
  installationUrl,
  accessToken,
  studyId,
  idempotencyKey,
  language,
  turns,
  conductedAt = null,
  sourceLabel = null,
}) {
  const origin = normalizeInstallationUrl(installationUrl);
  const token = validatePersonalAccessToken(accessToken);

  const input = {
    studyId,
    idempotencyKey,
    language,
    turns: turns.map((turn) => ({
      role: turn.role,
      text: turn.text,
      ...(turn.speaker !== undefined ? { speaker: turn.speaker } : {}),
      ...(turn.offsetMs !== undefined ? { offsetMs: turn.offsetMs } : {}),
    })),
    ...(conductedAt !== null && conductedAt !== undefined ? { conductedAt } : {}),
    ...(sourceLabel !== null && sourceLabel !== undefined ? { sourceLabel } : {}),
  };

  const payload = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'call_operation',
      arguments: {
        operation: 'importInterview',
        input,
      },
    },
  };

  const body = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(body, 'utf8');
  if (byteLength > MCP_MAX_BODY_BYTES) {
    throw new Error(
      `Import request is ${byteLength.toLocaleString()} bytes, exceeding /mcp's ${MCP_MAX_BODY_BYTES.toLocaleString()}-byte (2 MiB) limit. ` +
        `Save with --out <file.json> and upload it in the workspace "Import transcript" form instead.`,
    );
  }

  return {
    url: `${origin}/mcp`,
    init: {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'cf-access-token': token,
        Authorization: `Bearer ${token}`,
      },
      body,
    },
    payload,
  };
}

/**
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   idempotencyKey: string;
 *   language: string;
 *   turns: Array<{ role: 'interviewer' | 'participant'; text: string; speaker?: string | null; offsetMs?: number | null }>;
 *   conductedAt?: number | null;
 *   sourceLabel?: string | null;
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{
 *     status: number;
 *     ok: boolean;
 *     headers?: { get?: (name: string) => string | null };
 *     json?: () => Promise<any>;
 *   }>;
 * }} options
 */
export async function pushImportViaMcp({
  installationUrl,
  accessToken,
  studyId,
  idempotencyKey,
  language,
  turns,
  conductedAt = null,
  sourceLabel = null,
  fetchImpl = globalThis.fetch,
}) {
  const { url, init } = buildMcpImportRequest({
    installationUrl,
    accessToken,
    studyId,
    idempotencyKey,
    language,
    turns,
    conductedAt,
    sourceLabel,
  });

  const response = await fetchImpl(url, init);

  if (response.status === 302 || response.status === 303 || (response.status >= 300 && response.status < 400)) {
    const location = response.headers?.get?.('location') ?? '';
    const locationHint = location ? ` (redirected to ${location})` : '';
    throw new Error(
      `Cloudflare Access redirected the /mcp request with HTTP ${response.status}${locationHint}. ` +
        `Your personal Access JWT may be missing, expired, or issued for another application; refresh it via \`cloudflared access login ${normalizeInstallationUrl(installationUrl)}\`.`,
    );
  }

  if (response.status === 401) {
    throw new Error(
      'OpenInterviewer /mcp returned HTTP 401 (unauthenticated). Your personal Cloudflare Access JWT is invalid or expired.',
    );
  }
  if (response.status === 403) {
    throw new Error(
      'OpenInterviewer /mcp returned HTTP 403 (forbidden). Confirm you are using a personal researcher Access JWT (not a service token) and have write access to the study.',
    );
  }
  if (response.status === 413) {
    throw new Error(
      'OpenInterviewer /mcp returned HTTP 413 (request body too large). Save with --out <file.json> and upload in the browser "Import transcript" form.',
    );
  }
  if (!response.ok) {
    throw new Error(`OpenInterviewer /mcp returned unexpected HTTP ${response.status}.`);
  }

  let envelope;
  try {
    envelope = await response.json();
  } catch {
    throw new Error('OpenInterviewer /mcp returned non-JSON response.');
  }

  if (envelope?.error) {
    throw new Error(
      `MCP JSON-RPC error (${envelope.error.code ?? 'unknown'}): ${envelope.error.message ?? 'request failed'}`,
    );
  }

  const toolResult = envelope?.result;
  const contentText = Array.isArray(toolResult?.content)
    ? toolResult.content.find((entry) => entry?.type === 'text' && typeof entry?.text === 'string')?.text
    : null;

  if (toolResult?.isError) {
    throw new Error(`MCP call_operation failed: ${contentText || 'unknown error'}`);
  }
  if (!contentText) {
    throw new Error('OpenInterviewer /mcp response did not include tool output text.');
  }

  let reply;
  try {
    reply = JSON.parse(contentText);
  } catch {
    throw new Error(`OpenInterviewer /mcp returned non-JSON operation output: ${contentText.slice(0, 200)}`);
  }

  if (reply?.status === 'imported') {
    return reply;
  }
  if (reply?.status === 'key-reused') {
    throw new Error(
      `Import rejected with status "key-reused": idempotencyKey ${idempotencyKey} was already used in study ${studyId} for different transcript content or a deleted interview.`,
    );
  }
  throw new Error(`importInterview returned status "${reply?.status ?? 'unknown'}".`);
}

// ---------- CLI Orchestration ----------

/**
 * @param {string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>;
 *   stdout?: { write: (chunk: string) => unknown };
 *   stderr?: { write: (chunk: string) => unknown };
 *   transcribeWithGemini?: typeof transcribeWithGemini;
 *   transcribeWithOpenAI?: typeof transcribeWithOpenAI;
 *   readStdin?: () => Promise<string>;
 *   runCloudflared?: (installationUrl: string) => string | Promise<string>;
 *   fetchImpl?: Parameters<typeof pushImportViaMcp>[0]['fetchImpl'];
 * }} [deps]
 */
export async function runCli(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;

  const opts = parseCliArgs(argv, env);
  if (opts.help) {
    stdout.write(USAGE);
    return { exitCode: 0 };
  }

  // Validate /mcp personal Access JWT before incurring any paid transcription call.
  const accessToken = opts.shouldPush
    ? await resolveAccessToken({
        env,
        tokenStdin: opts.tokenStdin,
        useCloudflared: opts.useCloudflared,
        installationUrl: opts.installationUrl,
        readStdin: deps.readStdin,
        runCloudflared: deps.runCloudflared,
      })
    : null;

  let segments;
  let format = 'json';
  let fileSourceLabel = null;
  let transcription = null;
  let sourceSha256;

  if (opts.audioPath) {
    const fileInfo = await stat(opts.audioPath);
    if (fileInfo.size === 0) {
      throw new Error(`Audio file is empty: ${opts.audioPath}.`);
    }
    if (opts.provider === 'openai') {
      assertOpenAIAudioSize(fileInfo.size, opts.audioPath);
    }

    const audioBytes = await readFile(opts.audioPath);
    sourceSha256 = createHash('sha256').update(audioBytes).digest('hex');

    if (opts.provider === 'gemini') {
      const result = await (deps.transcribeWithGemini ?? transcribeWithGemini)({
        audioPath: opts.audioPath,
        mimeType: opts.audioMimeType,
        apiKey: env.GEMINI_API_KEY,
        model: opts.model,
        language: opts.language ?? undefined,
        stderr,
      });
      transcription = {
        provider: result.provider,
        requestedModel: result.requestedModel,
        servedModel: result.servedModel,
      };
      segments = result.segments;
    } else {
      const result = await (deps.transcribeWithOpenAI ?? transcribeWithOpenAI)({
        audioPath: opts.audioPath,
        mimeType: opts.audioMimeType,
        fileSizeBytes: audioBytes.byteLength,
        audioBytes,
        apiKey: env.OPENAI_API_KEY,
        model: opts.model,
        language: opts.language ?? undefined,
      });
      transcription = {
        provider: result.provider,
        requestedModel: result.requestedModel,
        servedModel: result.servedModel,
      };
      segments = result.segments;
    }
  } else {
    const rawBytes = await readFile(opts.inputTranscriptPath);
    sourceSha256 = createHash('sha256').update(rawBytes).digest('hex');
    const parsed = parsePreDiarizedTranscript(rawBytes.toString('utf8'), opts.inputTranscriptPath);
    format = parsed.format;
    fileSourceLabel = parsed.fileSourceLabel;
    segments = parsed.segments;
  }

  const sourceLabel = buildSourceLabel({
    customSource: opts.customSource,
    inputPath: opts.audioPath ?? opts.inputTranscriptPath,
    fileSourceLabel,
    transcription,
  });

  if (opts.outPath) {
    const outPayload = buildDiarizedOutput({ sourceLabel, segments });
    const outDir = path.dirname(path.resolve(opts.outPath));
    await mkdir(outDir, { recursive: true });
    await writeFile(opts.outPath, `${JSON.stringify(outPayload, null, 2)}\n`, 'utf8');
    stderr.write(`Wrote diarized transcript to ${opts.outPath} (${outPayload.turns.length} turns).\n`);
  }

  if (opts.dryRun) {
    if (opts.importMode && opts.speakerMapping) {
      mapAndMergeSegments(segments, opts.speakerMapping, { format });
    }
    stdout.write(
      formatDryRunSummary({
        sourceLabel,
        segments,
        mapping: opts.speakerMapping,
        transcription,
      }),
    );
    return { exitCode: 0, sourceLabel, segments };
  }

  if (opts.shouldPush) {
    const mapped = mapAndMergeSegments(segments, opts.speakerMapping, { format });
    const idempotencyKey = computeImportIdempotencyKey({
      audioSha256: sourceSha256,
      speakerMapping: opts.speakerMapping,
      language: opts.language,
    });
    const reply = await pushImportViaMcp({
      installationUrl: opts.installationUrl,
      accessToken,
      studyId: opts.studyId,
      idempotencyKey,
      language: opts.language,
      turns: mapped.turns,
      conductedAt: opts.conductedAt,
      sourceLabel,
      fetchImpl: deps.fetchImpl,
    });
    const replaySuffix = reply.replayed ? ' (replayed existing import)' : '';
    stdout.write(
      `Imported Interview ${reply.interview?.number ?? '?'} (${reply.interview?.id ?? 'unknown'})${replaySuffix}.\n`,
    );
    return { exitCode: 0, reply, idempotencyKey };
  }

  return { exitCode: 0, sourceLabel, segments };
}

function isMain(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(meta.url));
  } catch {
    return false;
  }
}

if (isMain(import.meta)) {
  runCli(process.argv.slice(2)).then(
    (result) => {
      process.exitCode = result?.exitCode ?? 0;
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`error: ${message}\n`);
      process.exitCode = 1;
    },
  );
}
