#!/usr/bin/env node
// Local BYOK audio diarization & batch transcript import CLI for OpenInterviewer.
//
// Transcribes and diarizes local interview audio with the researcher's own
// Gemini or OpenAI API key, parses pre-diarized transcripts (.vtt, .srt, .md,
// .txt, .docx, .json, .jsonl), writes browser-ready diarized JSON files (--out /
// --out-dir), previews detected speakers and offsets (--dry-run), or pushes
// single or batch imports directly into an OpenInterviewer study via /mcp
// (--import, plus optional --request-reading).
//
// Zero extra npm dependencies: uses Node built-ins plus dynamic imports of
// `@google/genai` and `openai` already installed in the repository.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-neon';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-transcribe-diarize';
export const OPENAI_AUDIO_CHAT_MODEL = 'gpt-audio-1.5';
export const OPENAI_DIARIZE_SUNSET_ISO = '2027-02-26';
export const OPENAI_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MCP_BATCH_TARGET_BODY_BYTES = Math.floor(1.6 * 1024 * 1024);
export const MAX_BATCH_IMPORT_ITEMS = 50;
export const MCP_MAX_JSONRPC_BATCH = 16;
export const MAX_IMPORTED_TRANSCRIPT_CHARS = 400_000;
export const MAX_TEXT_TRANSCRIPT_FILE_BYTES = 16 * 1024 * 1024;

export const INTERVIEW_LANGUAGES = Object.freeze(['en', 'zh', 'fr', 'ja', 'ko', 'es']);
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

// ---------- Shared import modules (src/lib/import/{timestamps,parseTranscript,docx}.ts) ----------

async function loadImportModules() {
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    if (warning?.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
    if (warning?.name === 'ExperimentalWarning' && /type stripping/i.test(String(warning.message))) return;
    for (const listener of listeners) listener(warning);
  });
  try {
    const [timestamps, parseTranscript, docx] = await Promise.all([
      import('../src/lib/import/timestamps.ts'),
      import('../src/lib/import/parseTranscript.ts'),
      import('../src/lib/import/docx.ts'),
    ]);
    return { timestamps, parseTranscript, docx };
  } finally {
    await new Promise((resolve) => process.nextTick(resolve));
    process.removeAllListeners('warning');
    for (const listener of listeners) process.on('warning', listener);
  }
}

const {
  timestamps: TIMESTAMPS_MOD,
  parseTranscript: PARSE_TRANSCRIPT_MOD,
  docx: DOCX_MOD,
} = await loadImportModules();

export const {
  MAX_RECORDING_OFFSET_MS,
  formatRecordingOffset,
  isValidRecordingOffsetMs,
  millisToRecordingOffsetMs,
  parseRecordingTimestampMs,
  secondsToRecordingOffsetMs,
} = TIMESTAMPS_MOD;

export const {
  MAX_SOURCE_LABEL_CHARS,
  SPEAKER_ROLES,
  TRANSCRIPT_FILE_EXTENSIONS,
  formatHintFromFileName,
  isTranscriptFileName,
  mergeImportedSegments,
  parseTranscriptSource,
  recognizedSpeakerRole,
  resolveSpeakerRoles,
} = PARSE_TRANSCRIPT_MOD;

export const {
  MAX_DOCX_BYTES,
  hasOle2Magic,
  hasZipMagic,
  isDocxFileName,
  parseDocxTranscript,
} = DOCX_MOD;

export const CLI_TRANSCRIPT_FILE_EXTENSIONS = Object.freeze([
  ...TRANSCRIPT_FILE_EXTENSIONS,
  '.docx',
]);

export const USAGE = `Usage: node scripts/transcribe-import.mjs [path...] [options]

Inputs (provide one or more audio files, transcript files, or directories)
  <path...>                   Audio files (${Object.keys(SUPPORTED_AUDIO_MIME_TYPES).join(', ')}),
                              transcript files (${CLI_TRANSCRIPT_FILE_EXTENSIONS.join(', ')}),
                              or directories containing supported files (flat scan)
  --input-transcript <path>   Explicit pre-diarized transcript path (flag may be repeated;
                              skips paid audio transcription)

Transcription options (audio inputs only)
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
  --out <file.json>           Write diarized JSON ({ sourceLabel, turns }) for a single input
                              ready to drag into the browser "Import transcript" form
  --out-dir <dir>             Write <stem>.diarized.json files into <dir> for 1 or many inputs
  --import                    Import directly into an OpenInterviewer study via /mcp
                              (single input uses importInterview; batches use importInterviews)
  --request-reading           With --import (not --dry-run), queue initial readings via /mcp
                              JSON-RPC batches (up to ${MCP_MAX_JSONRPC_BATCH} per POST)

Import options (required with --import unless --dry-run is set)
  --url <https://host>        OpenInterviewer installation base URL
  --study <studyId>           Target study ID
  --language <code>           One of: ${INTERVIEW_LANGUAGES.join(', ')}
  --map <spec>                Speaker mapping, e.g. "Speaker 1=interviewer,Speaker 2=participant"
                              Roles: interviewer, participant, omit (flag may be repeated;
                              recognized role labels like Interviewer/Participant/访谈者/受访者
                              resolve automatically without --map)
  --auto-map                  Assign remaining opaque speakers positionally (first unmatched ->
                              interviewer, others -> participant; single speaker -> participant)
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

// ---------- Helpers & Validation ----------

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const BATCH_HALTING_STATUSES = new Set([
  'held',
  'unavailable',
  'ambiguous',
  'forbidden',
  'not-found',
  'skipped',
]);

function truncateSurrogateSafe(text, maxChars) {
  if (text.length <= maxChars) return text;
  if (maxChars <= 0) return '';
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function cleanSingleLine(raw, maxChars) {
  if (typeof raw !== 'string') return '';
  return truncateSurrogateSafe(raw.replace(CONTROL_CHARS_RE, ' ').trim(), maxChars).trimEnd();
}

function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSupportedTranscriptFileName(filePath) {
  return isTranscriptFileName(filePath) || isDocxFileName(filePath);
}

function isLegacyDocFileName(filePath) {
  const base = path.basename(String(filePath ?? '').trim()).toLowerCase();
  return base.length > 4 && base.endsWith('.doc');
}

export function isAudioFileName(filePath) {
  const base = path.basename(String(filePath ?? '').trim());
  const ext = path.extname(base).toLowerCase();
  return ext.length > 0 && base.length > ext.length && Object.hasOwn(SUPPORTED_AUDIO_MIME_TYPES, ext);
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

/**
 * @param {string | string[] | null | undefined} specs
 * @returns {Record<string, 'interviewer' | 'participant' | 'omit'>}
 */
export function parseSpeakerMapSpec(specs) {
  const list = Array.isArray(specs) ? specs : typeof specs === 'string' ? [specs] : [];
  /** @type {Record<string, 'interviewer' | 'participant' | 'omit'>} */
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
      Object.defineProperty(mapping, speaker, {
        value: role,
        enumerable: true,
        configurable: true,
        writable: true,
      });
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
        'input-transcript': { type: 'string', multiple: true },
        'dry-run': { type: 'boolean', default: false },
        out: { type: 'string' },
        'out-dir': { type: 'string' },
        import: { type: 'boolean', default: false },
        'request-reading': { type: 'boolean', default: false },
        'auto-map': { type: 'boolean', default: false },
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

  const inputTranscriptPaths = (values['input-transcript'] ?? []).map((p) => p.trim()).filter(Boolean);
  const inputs = [
    ...positionals.map((p) => ({ path: p, explicitTranscript: false })),
    ...inputTranscriptPaths.map((p) => ({ path: p, explicitTranscript: true })),
  ];

  if (inputs.length === 0) {
    throw new Error(
      'Provide at least one audio file, transcript file, directory, or --input-transcript <path>. Run with --help for usage.',
    );
  }

  if (values.out && values['out-dir']) {
    throw new Error('Choose either --out <file.json> or --out-dir <dir>, not both.');
  }
  if (values.out && inputs.length > 1) {
    throw new Error('--out writes a single diarized JSON file; use --out-dir <dir> when processing multiple inputs.');
  }

  const singleInput = inputs.length === 1 ? inputs[0] : null;
  const audioPath =
    singleInput && !singleInput.explicitTranscript && isAudioFileName(singleInput.path)
      ? singleInput.path
      : null;
  const audioMimeType = audioPath ? mimeTypeForAudioPath(audioPath) : null;
  const inputTranscriptPath =
    singleInput && (singleInput.explicitTranscript || isSupportedTranscriptFileName(singleInput.path))
      ? singleInput.path
      : inputTranscriptPaths.length === 1 && positionals.length === 0
        ? inputTranscriptPaths[0]
        : null;

  const mayContainAudio =
    Boolean(values.provider) ||
    Boolean(values.model) ||
    inputs.some((item) => !item.explicitTranscript && !isSupportedTranscriptFileName(item.path));
  const provider = mayContainAudio ? resolveDefaultProvider(values.provider, env) : null;
  const model = mayContainAudio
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

  if (values['request-reading'] && !values.import) {
    throw new Error('--request-reading requires --import.');
  }

  const doImport = Boolean(values.import) && !values['dry-run'];
  const doDryRun = Boolean(values['dry-run']) || (!values.out && !values['out-dir'] && !values.import);

  let installationUrl = null;
  if (values.url !== undefined) {
    installationUrl = normalizeInstallationUrl(values.url);
  }

  if (values.import) {
    if (!values.language) {
      throw new Error('--import requires --language <en|zh|fr|ja|ko|es>.');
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
    inputs,
    audioPath,
    audioMimeType,
    inputTranscriptPath,
    inputTranscriptPaths,
    provider,
    model,
    dryRun: doDryRun,
    outPath: values.out ?? null,
    outDir: values['out-dir'] ?? null,
    importMode: Boolean(values.import),
    shouldPush: doImport,
    requestReading: Boolean(values['request-reading']) && doImport,
    autoMap: Boolean(values['auto-map']),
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

/**
 * Expands positional files, directories (flat lexicographical scan), and explicit
 * `--input-transcript` paths into an ordered, deduplicated list of typed inputs.
 *
 * @param {Array<string | { path: string; explicitTranscript?: boolean }>} inputSpecs
 * @returns {Promise<Array<{ kind: 'audio'; path: string; mimeType: string } | { kind: 'transcript'; path: string }>>}
 */
export async function resolveInputFiles(inputSpecs) {
  const resolved = [];
  const seenAbsolutePaths = new Set();

  const pushUnique = (entry) => {
    const abs = path.resolve(entry.path);
    if (seenAbsolutePaths.has(abs)) return;
    seenAbsolutePaths.add(abs);
    resolved.push(entry);
  };

  for (const rawSpec of inputSpecs) {
    const spec = typeof rawSpec === 'string' ? { path: rawSpec, explicitTranscript: false } : rawSpec;
    const specPath = spec.path;
    const info = await stat(specPath);

    if (info.isDirectory()) {
      if (spec.explicitTranscript) {
        throw new Error(`--input-transcript expects a transcript file path, not a directory ("${specPath}").`);
      }
      const dirEntries = await readdir(specPath, { withFileTypes: true });
      dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      let matchedInDir = 0;
      for (const entry of dirEntries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const fullPath = path.join(specPath, entry.name);
        if (isAudioFileName(entry.name)) {
          pushUnique({ kind: 'audio', path: fullPath, mimeType: mimeTypeForAudioPath(fullPath) });
          matchedInDir += 1;
        } else if (isSupportedTranscriptFileName(entry.name)) {
          pushUnique({ kind: 'transcript', path: fullPath });
          matchedInDir += 1;
        }
      }
      if (matchedInDir === 0) {
        throw new Error(
          `Directory "${specPath}" contains no supported audio (${Object.keys(SUPPORTED_AUDIO_MIME_TYPES).join(', ')}) or transcript (${CLI_TRANSCRIPT_FILE_EXTENSIONS.join(', ')}) files.`,
        );
      }
      continue;
    }

    if (!info.isFile()) {
      throw new Error(`Input path is not a regular file or directory: "${specPath}".`);
    }

    if (spec.explicitTranscript) {
      pushUnique({ kind: 'transcript', path: specPath });
    } else if (isAudioFileName(specPath)) {
      pushUnique({ kind: 'audio', path: specPath, mimeType: mimeTypeForAudioPath(specPath) });
    } else if (isSupportedTranscriptFileName(specPath)) {
      pushUnique({ kind: 'transcript', path: specPath });
    } else if (isLegacyDocFileName(specPath)) {
      throw new Error(
        'Legacy .doc files are not supported. Save the document as .docx or .txt in Word and try again.',
      );
    } else {
      throw new Error(
        `Unsupported file "${specPath}". Supported audio: ${Object.keys(SUPPORTED_AUDIO_MIME_TYPES).join(', ')}; supported transcripts: ${CLI_TRANSCRIPT_FILE_EXTENSIONS.join(', ')}.`,
      );
    }
  }

  if (resolved.length === 0) {
    throw new Error('No supported audio or transcript files were found.');
  }

  return resolved;
}

/**
 * Computes `<stem>.diarized.json` output paths under `outDir`, disambiguating
 * duplicate stems, resolved input paths, and any `existingPaths` already on disk
 * (case-insensitively) as `<stem>-2.diarized.json`, `<stem>-3.diarized.json`, etc.
 *
 * @param {string[]} inputPaths
 * @param {string} outDir
 * @param {{ existingPaths?: Iterable<string> }} [options]
 * @returns {string[]}
 */
export function assignOutDirPaths(inputPaths, outDir, options = {}) {
  const reserved = new Set();
  for (const inputPath of inputPaths) {
    reserved.add(path.resolve(inputPath).toLowerCase());
  }
  if (options.existingPaths) {
    for (const existingPath of options.existingPaths) {
      reserved.add(path.resolve(existingPath).toLowerCase());
    }
  }
  return inputPaths.map((inputPath) => {
    const ext = path.extname(inputPath);
    const stem = path.basename(inputPath, ext) || 'transcript';
    let candidate = `${stem}.diarized.json`;
    let suffix = 2;
    while (reserved.has(path.resolve(path.join(outDir, candidate)).toLowerCase())) {
      candidate = `${stem}-${suffix}.diarized.json`;
      suffix += 1;
    }
    const targetPath = path.join(outDir, candidate);
    reserved.add(path.resolve(targetPath).toLowerCase());
    return targetPath;
  });
}

async function writeExclusiveOutDirFile(initialPath, content, inputPath) {
  const outDir = path.dirname(initialPath);
  const ext = path.extname(inputPath);
  const stem = path.basename(inputPath, ext) || 'transcript';
  let targetPath = initialPath;
  let suffix = 2;
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    try {
      await writeFile(targetPath, content, { encoding: 'utf8', flag: 'wx' });
      return targetPath;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
        targetPath = path.join(outDir, `${stem}-${suffix}.diarized.json`);
        suffix += 1;
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Unable to find an unused output filename in "${outDir}" for "${inputPath}".`);
}

// ---------- Pre-diarized transcript parsing (delegated to src/lib/import/{parseTranscript,docx}.ts) ----------

export function parsePreDiarizedTranscript(rawText, filePath = '') {
  const formatHint = formatHintFromFileName(filePath);
  const parsed = parseTranscriptSource(
    String(rawText ?? ''),
    formatHint !== undefined ? { formatHint } : undefined,
  );
  if (!parsed.ok) {
    const prefix = filePath ? `Unable to parse transcript "${filePath}": ` : '';
    throw new Error(`${prefix}${parsed.error}`);
  }
  return {
    format: parsed.format,
    fileSourceLabel: parsed.sourceLabel,
    speakers: parsed.speakers,
    segments: parsed.segments,
  };
}

async function readLeadingMagicBytes(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const header = new Uint8Array(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    return header.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Checks transcript file size before reading the full file into memory,
 * rejecting `.docx` (or ZIP-magic) files over `MAX_DOCX_BYTES` (4 MiB),
 * oversized OLE2 `.doc` files, and plain-text transcripts over
 * `MAX_TEXT_TRANSCRIPT_FILE_BYTES` (16 MiB).
 *
 * @param {string} filePath
 */
export async function assertTranscriptFileSize(filePath) {
  const fileInfo = await stat(filePath);
  if (isDocxFileName(filePath)) {
    if (fileInfo.size > MAX_DOCX_BYTES) {
      throw new Error(`Unable to parse transcript "${filePath}": Word document exceeds the 4 MiB size limit.`);
    }
    return fileInfo.size;
  }
  if (fileInfo.size > MAX_DOCX_BYTES) {
    const header = await readLeadingMagicBytes(filePath);
    if (hasOle2Magic(header)) {
      throw new Error(
        `Unable to parse transcript "${filePath}": Legacy .doc files are not supported. Save the document as .docx or .txt in Word and try again.`,
      );
    }
    if (hasZipMagic(header)) {
      throw new Error(`Unable to parse transcript "${filePath}": Word document exceeds the 4 MiB size limit.`);
    }
    if (fileInfo.size > MAX_TEXT_TRANSCRIPT_FILE_BYTES) {
      throw new Error(
        `Transcript file "${filePath}" is ${fileInfo.size.toLocaleString()} bytes, exceeding the 16 MiB local file size limit (imported transcripts are limited to ${MAX_IMPORTED_TRANSCRIPT_CHARS.toLocaleString()} characters).`,
      );
    }
  }
  return fileInfo.size;
}

/**
 * Parses raw transcript file bytes, routing `.docx` archives (and ZIP/OLE2
 * binary inputs) through `parseDocxTranscript` and UTF-8 text files through
 * `parsePreDiarizedTranscript`.
 *
 * @param {Uint8Array} rawBytes
 * @param {string} [filePath]
 */
export async function parseTranscriptFileBytes(rawBytes, filePath = '') {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (isDocxFileName(filePath) || hasZipMagic(bytes) || hasOle2Magic(bytes)) {
    const parsed = await parseDocxTranscript(bytes);
    if (!parsed.ok) {
      const prefix = filePath ? `Unable to parse transcript "${filePath}": ` : '';
      throw new Error(`${prefix}${parsed.error}`);
    }
    return {
      format: parsed.format,
      fileSourceLabel: parsed.sourceLabel,
      speakers: parsed.speakers,
      segments: parsed.segments,
    };
  }
  let decodedText;
  try {
    decodedText = UTF8_FATAL_DECODER.decode(bytes);
  } catch {
    const target = filePath ? ` "${filePath}"` : '';
    throw new Error(
      `Transcript file${target} is not valid UTF-8 text. Re-save the file as UTF-8 before importing.`,
    );
  }
  return parsePreDiarizedTranscript(decodedText, filePath);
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
  let jsonSlice = trimmed;
  try {
    JSON.parse(trimmed);
  } catch {
    const start = trimmed.search(/[\[{]/);
    const end = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
    if (start === -1 || end <= start) {
      throw new Error(`${providerLabel} returned malformed JSON for diarized utterances.`);
    }
    jsonSlice = trimmed.slice(start, end + 1);
    try {
      JSON.parse(jsonSlice);
    } catch {
      throw new Error(`${providerLabel} returned malformed JSON for diarized utterances.`);
    }
  }
  const parsed = parseTranscriptSource(jsonSlice, { formatHint: 'json' });
  if (!parsed.ok) {
    if (parsed.reason === 'no-turns') {
      throw new Error(`${providerLabel} transcription contained no non-empty speaker utterances.`);
    }
    throw new Error(`${providerLabel} returned invalid diarized utterances: ${parsed.error}`);
  }
  return parsed.segments;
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
  const parsed = parseTranscriptSource(JSON.stringify({ segments: response.segments }), { formatHint: 'json' });
  if (!parsed.ok) {
    if (parsed.reason === 'no-turns') {
      throw new Error('OpenAI diarization response contained no non-empty speaker segments.');
    }
    throw new Error(`OpenAI diarization response was invalid: ${parsed.error}`);
  }
  return parsed.segments;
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
  const boundedBase = truncateSurrogateSafe(base, maxBaseLen).trimEnd();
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

function uniqueSpeakersFromSegments(segments) {
  const speakers = [];
  const seen = new Set();
  for (const segment of segments) {
    if (!seen.has(segment.speaker)) {
      seen.add(segment.speaker);
      speakers.push(segment.speaker);
    }
  }
  return speakers;
}

/**
 * Resolves speaker roles via `resolveSpeakerRoles` (auto-recognizing unambiguous
 * multilingual role labels, failing closed on opaque speakers unless mapped or
 * `options.autoMap === true`) and merges adjacent same-speaker turns via
 * `mergeImportedSegments`.
 *
 * @param {Array<{ speaker: string; text: string; timestamp?: string | null; offsetMs?: number | null }>} segments
 * @param {Record<string, 'interviewer' | 'participant' | 'omit'> | null | undefined} mapping
 * @param {{ format?: 'vtt' | 'srt' | 'markdown' | 'json' | 'jsonl'; autoMap?: boolean }} [options]
 */
export function mapAndMergeSegments(segments, mapping, options = {}) {
  const format = options.format ?? 'json';
  const speakers = uniqueSpeakersFromSegments(segments);
  const resolved = resolveSpeakerRoles(speakers, mapping ?? null, {
    fallbackPositional: Boolean(options.autoMap),
  });

  if (!resolved.ok) {
    throw new Error(
      `Unmapped speaker(s): ${resolved.unmappedSpeakers.map((s) => `"${s}"`).join(', ')}. ` +
        `Map every detected speaker to interviewer, participant, or omit via --map (or pass --auto-map).`,
    );
  }

  const merged = mergeImportedSegments(segments, resolved.mapping, { format });
  if (!merged.ok) {
    throw new Error(merged.error);
  }

  if (merged.totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) {
    throw new Error(
      `Mapped transcript has ${merged.totalChars.toLocaleString()} characters, exceeding the ${MAX_IMPORTED_TRANSCRIPT_CHARS.toLocaleString()}-character limit.`,
    );
  }

  return {
    turns: merged.turns,
    participantTurns: merged.participantTurns,
    totalChars: merged.totalChars,
    resolvedMapping: resolved.mapping,
  };
}

/**
 * @param {{
 *   audioSha256: string;
 *   speakerMapping?: Record<string, string> | null;
 *   language: string;
 *   conductedAt?: number | null;
 *   sourceLabel?: string | null;
 * }} options
 */
export function computeImportIdempotencyKey({
  audioSha256,
  speakerMapping,
  language,
  conductedAt,
  sourceLabel,
}) {
  if (typeof audioSha256 !== 'string' || audioSha256.trim().length === 0) {
    throw new Error('audioSha256 is required to compute a deterministic idempotencyKey.');
  }
  const canonicalMapping = Object.keys(speakerMapping ?? {})
    .sort()
    .map((speaker) => [speaker, speakerMapping[speaker]]);
  const keyPayload = {
    audioSha256: audioSha256.trim().toLowerCase(),
    speakerMapping: canonicalMapping,
    language,
    ...(conductedAt !== undefined && conductedAt !== null ? { conductedAt } : {}),
    ...(sourceLabel !== undefined && sourceLabel !== null ? { sourceLabel } : {}),
  };
  return createHash('sha256')
    .update(JSON.stringify(keyPayload), 'utf8')
    .digest('hex');
}

export function computeReadingIdempotencyKey(studyId, interviewId) {
  return createHash('sha256').update(`initial-reading:${studyId}:${interviewId}`, 'utf8').digest('hex');
}

/**
 * @param {{
 *   sourceLabel?: string | null;
 *   segments: Array<{ speaker: string; text: string; timestamp?: string | null; offsetMs?: number | null }>;
 *   mapping?: Record<string, string> | null;
 *   autoMap?: boolean;
 *   transcription?: { provider: string; requestedModel?: string | null; servedModel?: string | null } | null;
 * }} options
 */
export function formatDryRunSummary({ sourceLabel, segments, mapping, autoMap = false, transcription }) {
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

  const speakers = [...bySpeaker.keys()];
  const strictResolved = resolveSpeakerRoles(speakers, mapping ?? null, { fallbackPositional: false });
  const positionalResolved = resolveSpeakerRoles(speakers, mapping ?? null, { fallbackPositional: true });

  lines.push('');
  lines.push('Detected speakers:');
  for (const [speaker, info] of bySpeaker) {
    let roleTag = '';
    if (mapping && Object.hasOwn(mapping, speaker)) {
      roleTag = ` -> ${mapping[speaker]}`;
    } else {
      const recognized = recognizedSpeakerRole(speaker);
      if (recognized !== null) {
        roleTag = ` -> ${recognized} (auto)`;
      } else if (autoMap && positionalResolved.ok && Object.hasOwn(positionalResolved.mapping, speaker)) {
        roleTag = ` -> ${positionalResolved.mapping[speaker]} (auto-map)`;
      }
    }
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

  if (!strictResolved.ok && !autoMap && positionalResolved.ok) {
    const suggested = strictResolved.unmappedSpeakers
      .map((name) => `${name}=${positionalResolved.mapping[name]}`)
      .join(',');
    lines.push('');
    lines.push(`Example mapping flag: --map "${suggested}"`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Formats per-file summaries plus an aggregate batch speaker table and suggested
 * `--map` flag across all files in a multi-file `--dry-run`.
 *
 * @param {Array<{
 *   inputPath: string;
 *   sourceLabel?: string | null;
 *   segments: Array<{ speaker: string; text: string; timestamp?: string | null; offsetMs?: number | null }>;
 *   transcription?: { provider: string; requestedModel?: string | null; servedModel?: string | null } | null;
 * }>} entries
 * @param {{ mapping?: Record<string, string> | null; autoMap?: boolean }} [options]
 */
export function formatBatchDryRunSummary(entries, { mapping = null, autoMap = false } = {}) {
  const sections = [];
  sections.push(`Dry-run batch summary (${entries.length} files)`);

  const aggregateSpeakers = new Map();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const header = `\n[${i + 1}/${entries.length}] ${entry.inputPath}`;
    const body = formatDryRunSummary({
      sourceLabel: entry.sourceLabel,
      segments: entry.segments,
      mapping,
      autoMap,
      transcription: entry.transcription,
    }).trimEnd();
    sections.push(`${header}\n${body}`);

    const fileSpeakers = uniqueSpeakersFromSegments(entry.segments);
    const fileStrict = resolveSpeakerRoles(fileSpeakers, mapping ?? null, { fallbackPositional: false });
    const filePositional = resolveSpeakerRoles(fileSpeakers, mapping ?? null, { fallbackPositional: true });

    const seenInFile = new Set();
    for (const seg of entry.segments) {
      let info = aggregateSpeakers.get(seg.speaker);
      if (info) {
        info.count += 1;
      } else {
        info = {
          count: 1,
          files: 0,
          sample: seg.text.replace(/\s+/g, ' ').trim(),
          resolvedTags: new Set(),
          suggestedRoles: new Set(),
          hasUnmapped: false,
        };
        aggregateSpeakers.set(seg.speaker, info);
      }

      if (!seenInFile.has(seg.speaker)) {
        seenInFile.add(seg.speaker);
        info.files += 1;

        if (mapping && Object.hasOwn(mapping, seg.speaker)) {
          info.resolvedTags.add(mapping[seg.speaker]);
        } else {
          const recognized = recognizedSpeakerRole(seg.speaker);
          if (recognized !== null) {
            info.resolvedTags.add(`${recognized} (auto)`);
          } else if (autoMap && filePositional.ok && Object.hasOwn(filePositional.mapping, seg.speaker)) {
            info.resolvedTags.add(`${filePositional.mapping[seg.speaker]} (auto-map)`);
          } else {
            info.hasUnmapped = true;
            info.resolvedTags.add('unmapped');
          }
        }

        if (!fileStrict.ok && fileStrict.unmappedSpeakers.includes(seg.speaker) && filePositional.ok) {
          info.suggestedRoles.add(filePositional.mapping[seg.speaker]);
        }
      }
    }
  }

  const allSpeakers = [...aggregateSpeakers.keys()];
  const unmappedSpeakers = allSpeakers.filter((speaker) => aggregateSpeakers.get(speaker).hasUnmapped);

  const footer = ['', `Batch speaker summary (${allSpeakers.length} distinct speakers across ${entries.length} files):`];
  for (const [speaker, info] of aggregateSpeakers) {
    const tags = [...info.resolvedTags];
    const roleTag = tags.length === 1 ? tags[0] : `varies by file: ${tags.join(' / ')}`;
    const preview = info.sample.length > 64 ? `${info.sample.slice(0, 64).trimEnd()}…` : info.sample;
    footer.push(
      `  - ${speaker} (${info.count} ${info.count === 1 ? 'turn' : 'turns'}, ${info.files} ${info.files === 1 ? 'file' : 'files'} -> ${roleTag}): ${preview}`,
    );
  }

  if (unmappedSpeakers.length > 0 && !autoMap) {
    const conflicting = unmappedSpeakers.filter((name) => aggregateSpeakers.get(name).suggestedRoles.size > 1);
    footer.push('');
    if (conflicting.length > 0) {
      footer.push(
        `Speaker order varies across files (${conflicting.map((s) => `"${s}"`).join(', ')}); pass an explicit --map "..." naming each speaker's role.`,
      );
    } else {
      const suggested = unmappedSpeakers
        .map((name) => `${name}=${[...aggregateSpeakers.get(name).suggestedRoles][0]}`)
        .join(',');
      footer.push(`Suggested batch mapping flag: --map "${suggested}"`);
    }
  } else {
    footer.push('');
    footer.push('All batch speakers resolved.');
  }

  sections.push(footer.join('\n'));
  return `${sections.join('\n')}\n`;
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

function buildMcpPostInit(accessToken, body) {
  const token = validatePersonalAccessToken(accessToken);
  return {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'cf-access-token': token,
      Authorization: `Bearer ${token}`,
    },
    body,
  };
}

async function sendMcpHttpRequest({ url, init, installationUrl, fetchImpl = globalThis.fetch }) {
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
      'OpenInterviewer /mcp returned HTTP 413 (request body too large; limit is 2 MiB). Split oversized recordings or transcripts into smaller parts before importing.',
    );
  }
  if (!response.ok) {
    throw new Error(`OpenInterviewer /mcp returned unexpected HTTP ${response.status}.`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('OpenInterviewer /mcp returned non-JSON response.');
  }
}

function extractMcpToolReply(envelope) {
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

  try {
    return JSON.parse(contentText);
  } catch {
    throw new Error(`OpenInterviewer /mcp returned non-JSON operation output: ${contentText.slice(0, 200)}`);
  }
}

function formatTurnsForMcp(turns) {
  return turns.map((turn) => ({
    role: turn.role,
    text: turn.text,
    ...(turn.speaker !== undefined ? { speaker: turn.speaker } : {}),
    ...(turn.offsetMs !== undefined ? { offsetMs: turn.offsetMs } : {}),
  }));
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

  const input = {
    studyId,
    idempotencyKey,
    language,
    turns: formatTurnsForMcp(turns),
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
      `Import request is ${byteLength.toLocaleString()} bytes, exceeding OpenInterviewer's ${MCP_MAX_BODY_BYTES.toLocaleString()}-byte (2 MiB) request limit. ` +
        `Split the recording or transcript into smaller parts before importing.`,
    );
  }

  return {
    url: `${origin}/mcp`,
    init: buildMcpPostInit(accessToken, body),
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

  const envelope = await sendMcpHttpRequest({ url, init, installationUrl, fetchImpl });
  const reply = extractMcpToolReply(envelope);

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

function formatBatchItemForMcp(item, defaultLanguage) {
  return {
    idempotencyKey: item.idempotencyKey,
    language: item.language ?? defaultLanguage,
    turns: formatTurnsForMcp(item.turns),
    ...(item.conductedAt !== null && item.conductedAt !== undefined ? { conductedAt: item.conductedAt } : {}),
    ...(item.sourceLabel !== null && item.sourceLabel !== undefined ? { sourceLabel: item.sourceLabel } : {}),
  };
}

function makeBatchImportPayload(studyId, language, wireItems) {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'call_operation',
      arguments: {
        operation: 'importInterviews',
        input: {
          studyId,
          language,
          items: wireItems,
        },
      },
    },
  };
}

/**
 * Splits batch import items into chunks that stay within `maxItems` (50) and
 * `targetBodyBytes` (~1.6 MiB, always <= `maxBodyBytes` = 2 MiB). Throws with
 * a clear browser fallback message if any single transcript alone exceeds 2 MiB.
 *
 * @param {{
 *   studyId: string;
 *   language: string;
 *   items: Array<{
 *     idempotencyKey: string;
 *     language?: string;
 *     turns: Array<{ role: 'interviewer' | 'participant'; text: string; speaker?: string | null; offsetMs?: number | null }>;
 *     conductedAt?: number | null;
 *     sourceLabel?: string | null;
 *   }>;
 *   maxItems?: number;
 *   targetBodyBytes?: number;
 *   maxBodyBytes?: number;
 * }} options
 */
export function chunkBatchImportItems({
  studyId,
  language,
  items,
  maxItems = MAX_BATCH_IMPORT_ITEMS,
  targetBodyBytes = MCP_BATCH_TARGET_BODY_BYTES,
  maxBodyBytes = MCP_MAX_BODY_BYTES,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Batch import requires at least one interview item.');
  }

  const effectiveTarget = Math.min(targetBodyBytes, maxBodyBytes);
  const baseBytes = Buffer.byteLength(JSON.stringify(makeBatchImportPayload(studyId, language, [])), 'utf8');
  const chunks = [];
  let current = [];
  let currentBytes = baseBytes;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const wireItem = formatBatchItemForMcp(item, language);
    const itemBytes = Buffer.byteLength(JSON.stringify(wireItem), 'utf8');

    if (baseBytes + itemBytes > maxBodyBytes) {
      const label = item.sourceLabel || `item #${i + 1}`;
      throw new Error(
        `Transcript "${label}" alone is ${(baseBytes + itemBytes).toLocaleString()} bytes, exceeding OpenInterviewer's ${maxBodyBytes.toLocaleString()}-byte (2 MiB) request limit. ` +
          `Save with --out-dir <dir> and split the transcript into smaller parts before importing.`,
      );
    }

    const addedBytes = (current.length > 0 ? 1 : 0) + itemBytes;
    if (current.length > 0 && (current.length >= maxItems || currentBytes + addedBytes > effectiveTarget)) {
      chunks.push(current);
      current = [item];
      currentBytes = baseBytes + itemBytes;
    } else {
      current.push(item);
      currentBytes += addedBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

/**
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   language: string;
 *   items: Array<{
 *     idempotencyKey: string;
 *     language?: string;
 *     turns: Array<{ role: 'interviewer' | 'participant'; text: string; speaker?: string | null; offsetMs?: number | null }>;
 *     conductedAt?: number | null;
 *     sourceLabel?: string | null;
 *   }>;
 * }} options
 */
export function buildMcpBatchImportRequest({
  installationUrl,
  accessToken,
  studyId,
  language,
  items,
}) {
  const origin = normalizeInstallationUrl(installationUrl);
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Batch import requires at least one interview item.');
  }
  if (items.length > MAX_BATCH_IMPORT_ITEMS) {
    throw new Error(
      `Batch import request has ${items.length} items, exceeding importInterviews's ${MAX_BATCH_IMPORT_ITEMS}-item limit.`,
    );
  }

  const wireItems = items.map((item) => formatBatchItemForMcp(item, language));
  const payload = makeBatchImportPayload(studyId, language, wireItems);
  const body = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(body, 'utf8');
  if (byteLength > MCP_MAX_BODY_BYTES) {
    throw new Error(
      `Batch import request is ${byteLength.toLocaleString()} bytes, exceeding OpenInterviewer's ${MCP_MAX_BODY_BYTES.toLocaleString()}-byte (2 MiB) request limit. ` +
        `Send fewer items per batch or split oversized transcripts into smaller parts.`,
    );
  }

  return {
    url: `${origin}/mcp`,
    init: buildMcpPostInit(accessToken, body),
    payload,
  };
}

/**
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   language: string;
 *   items: Array<{
 *     idempotencyKey: string;
 *     language?: string;
 *     turns: Array<{ role: 'interviewer' | 'participant'; text: string; speaker?: string | null; offsetMs?: number | null }>;
 *     conductedAt?: number | null;
 *     sourceLabel?: string | null;
 *   }>;
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{
 *     status: number;
 *     ok: boolean;
 *     headers?: { get?: (name: string) => string | null };
 *     json?: () => Promise<any>;
 *   }>;
 *   maxItems?: number;
 *   targetBodyBytes?: number;
 *   hasAudio?: boolean;
 * }} options
 */
export async function pushBatchImportViaMcp({
  installationUrl,
  accessToken,
  studyId,
  language,
  items,
  fetchImpl = globalThis.fetch,
  maxItems = MAX_BATCH_IMPORT_ITEMS,
  targetBodyBytes = MCP_BATCH_TARGET_BODY_BYTES,
  hasAudio = false,
}) {
  const chunks = chunkBatchImportItems({ studyId, language, items, maxItems, targetBodyBytes });
  const priorNoteFor = (count) => {
    if (count <= 0) return '';
    return hasAudio
      ? ` (${count} interview(s) already imported in earlier chunk(s); save diarized JSON with --out-dir <dir> before importing audio batches so retries do not re-run paid transcription.)`
      : ` (${count} interview(s) already imported in earlier chunk(s); re-run the same command on these transcripts to replay safely.)`;
  };

  let importedCount = 0;
  let replayedCount = 0;
  let failedCount = 0;
  let chunksSent = 0;
  let halted = false;
  const results = [];
  let globalOffset = 0;

  for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
    const chunk = chunks[chunkIdx];
    const { url, init } = buildMcpBatchImportRequest({
      installationUrl,
      accessToken,
      studyId,
      language,
      items: chunk,
    });
    chunksSent += 1;

    let reply;
    try {
      const envelope = await sendMcpHttpRequest({ url, init, installationUrl, fetchImpl });
      reply = extractMcpToolReply(envelope);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (importedCount > 0) {
        throw new Error(`${detail}${priorNoteFor(importedCount)}`);
      }
      throw error;
    }

    if (reply?.status === 'invalid-items') {
      const detail = Array.isArray(reply.errors)
        ? reply.errors
            .map((entry) => {
              const globalIdx = globalOffset + (typeof entry.index === 'number' ? entry.index : 0) + 1;
              const label = entry.sourceLabel ? ` (${entry.sourceLabel})` : '';
              const unmapped =
                Array.isArray(entry.unmappedSpeakers) && entry.unmappedSpeakers.length > 0
                  ? ` [unmapped: ${entry.unmappedSpeakers.join(', ')}]`
                  : '';
              return `#${globalIdx}${label}: ${entry.reason ?? 'invalid'} - ${entry.error ?? 'validation failed'}${unmapped}`;
            })
            .join('; ')
        : 'one or more items failed validation';
      throw new Error(`importInterviews rejected batch items: ${detail}${priorNoteFor(importedCount)}`);
    }

    if (reply?.status !== 'completed' || !Array.isArray(reply.results)) {
      throw new Error(`importInterviews returned status "${reply?.status ?? 'unknown'}".${priorNoteFor(importedCount)}`);
    }

    importedCount += typeof reply.importedCount === 'number' ? reply.importedCount : 0;
    replayedCount += typeof reply.replayedCount === 'number' ? reply.replayedCount : 0;
    failedCount += typeof reply.failedCount === 'number' ? reply.failedCount : 0;

    let chunkHalted = false;
    for (let j = 0; j < reply.results.length; j += 1) {
      const itemResult = reply.results[j];
      const localIndex = typeof itemResult.index === 'number' ? itemResult.index : j;
      if (BATCH_HALTING_STATUSES.has(itemResult?.status)) {
        chunkHalted = true;
      }
      results.push({
        ...itemResult,
        index: globalOffset + localIndex,
      });
    }

    globalOffset += chunk.length;

    if (chunkHalted && chunkIdx + 1 < chunks.length) {
      halted = true;
      for (let restIdx = chunkIdx + 1; restIdx < chunks.length; restIdx += 1) {
        for (const skippedItem of chunks[restIdx]) {
          failedCount += 1;
          results.push({
            index: globalOffset,
            idempotencyKey: skippedItem.idempotencyKey,
            status: 'skipped',
          });
          globalOffset += 1;
        }
      }
      break;
    }
  }

  return {
    status: 'completed',
    chunks: chunksSent,
    totalChunks: chunks.length,
    halted,
    importedCount,
    replayedCount,
    failedCount,
    results,
  };
}

/**
 * Builds one `/mcp` JSON-RPC batch POST containing up to `MCP_MAX_JSONRPC_BATCH` (16)
 * `call_operation("requestReading", ...)` messages.
 *
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   interviewIds: string[];
 *   idOffset?: number;
 * }} options
 */
export function buildMcpReadingBatchRequest({
  installationUrl,
  accessToken,
  studyId,
  interviewIds,
  idOffset = 0,
}) {
  const origin = normalizeInstallationUrl(installationUrl);
  if (!Array.isArray(interviewIds) || interviewIds.length === 0) {
    throw new Error('At least one interviewId is required to request readings.');
  }
  if (interviewIds.length > MCP_MAX_JSONRPC_BATCH) {
    throw new Error(
      `JSON-RPC reading batch has ${interviewIds.length} messages, exceeding /mcp's ${MCP_MAX_JSONRPC_BATCH}-message limit.`,
    );
  }

  const payload = interviewIds.map((interviewId, idx) => ({
    jsonrpc: '2.0',
    id: idOffset + idx + 1,
    method: 'tools/call',
    params: {
      name: 'call_operation',
      arguments: {
        operation: 'requestReading',
        input: {
          interviewId,
          expectedGeneration: 0,
          idempotencyKey: computeReadingIdempotencyKey(studyId, interviewId),
        },
      },
    },
  }));

  const body = JSON.stringify(payload);
  return {
    url: `${origin}/mcp`,
    init: buildMcpPostInit(accessToken, body),
    payload,
  };
}

/**
 * Queues initial readings via `/mcp` JSON-RPC batches (up to 16 per POST).
 * Never throws away completed imports on `state-changed` or `limited` responses:
 * reports queued, already-queued, already-had-reading, rate-limited (with
 * `retryAfterSeconds`), and any failed items cleanly.
 *
 * @param {{
 *   installationUrl: string;
 *   accessToken: string;
 *   studyId: string;
 *   interviewIds: string[];
 *   fetchImpl?: (url: string, init?: RequestInit) => Promise<{
 *     status: number;
 *     ok: boolean;
 *     headers?: { get?: (name: string) => string | null };
 *     json?: () => Promise<any>;
 *   }>;
 *   maxBatchSize?: number;
 * }} options
 */
export async function requestReadingsViaMcp({
  installationUrl,
  accessToken,
  studyId,
  interviewIds,
  fetchImpl = globalThis.fetch,
  maxBatchSize = MCP_MAX_JSONRPC_BATCH,
}) {
  const summary = {
    requestedTotal: interviewIds.length,
    batchesSent: 0,
    queuedCount: 0,
    existingCount: 0,
    alreadyHasReadingCount: 0,
    limitedCount: 0,
    retryAfterSeconds: null,
    failedCount: 0,
    results: [],
  };

  if (interviewIds.length === 0) return summary;

  let hitRateLimit = false;
  for (let offset = 0; offset < interviewIds.length; offset += maxBatchSize) {
    const slice = interviewIds.slice(offset, offset + maxBatchSize);
    if (hitRateLimit) {
      for (const interviewId of slice) {
        summary.limitedCount += 1;
        summary.results.push({
          interviewId,
          status: 'limited',
          retryAfterSeconds: summary.retryAfterSeconds,
          skippedAfterLimit: true,
        });
      }
      continue;
    }

    const { url, init } = buildMcpReadingBatchRequest({
      installationUrl,
      accessToken,
      studyId,
      interviewIds: slice,
      idOffset: offset,
    });
    summary.batchesSent += 1;

    let rawResponse;
    try {
      rawResponse = await sendMcpHttpRequest({ url, init, installationUrl, fetchImpl });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      for (const interviewId of slice) {
        summary.failedCount += 1;
        summary.results.push({ interviewId, status: 'error', error: detail });
      }
      continue;
    }

    const envelopes = Array.isArray(rawResponse) ? rawResponse : [rawResponse];
    const byId = new Map();
    const duplicateIds = new Set();
    for (const envItem of envelopes) {
      if (isPlainRecord(envItem) && envItem.id !== undefined && envItem.id !== null) {
        if (byId.has(envItem.id)) {
          duplicateIds.add(envItem.id);
        } else {
          byId.set(envItem.id, envItem);
        }
      }
    }

    for (let i = 0; i < slice.length; i += 1) {
      const interviewId = slice[i];
      const expectedId = offset + i + 1;

      if (duplicateIds.has(expectedId)) {
        summary.failedCount += 1;
        summary.results.push({
          interviewId,
          status: 'error',
          error: `Duplicate JSON-RPC response for request id ${expectedId}.`,
        });
        continue;
      }

      const envItem = byId.get(expectedId);
      if (!envItem) {
        summary.failedCount += 1;
        summary.results.push({
          interviewId,
          status: 'error',
          error: `Missing JSON-RPC response for request id ${expectedId}.`,
        });
        continue;
      }

      let reply;
      try {
        reply = extractMcpToolReply(envItem);
      } catch (error) {
        summary.failedCount += 1;
        summary.results.push({
          interviewId,
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      if (reply?.status === 'accepted') {
        summary.queuedCount += 1;
        summary.results.push({ interviewId, status: 'accepted', runId: reply.runId, generation: reply.generation });
      } else if (reply?.status === 'existing') {
        summary.existingCount += 1;
        summary.results.push({ interviewId, status: 'existing', runId: reply.runId, generation: reply.generation });
      } else if (reply?.status === 'state-changed') {
        summary.alreadyHasReadingCount += 1;
        summary.results.push({ interviewId, status: 'state-changed' });
      } else if (reply?.status === 'limited') {
        hitRateLimit = true;
        summary.limitedCount += 1;
        const retryAfter =
          typeof reply.retryAfterSeconds === 'number' && Number.isFinite(reply.retryAfterSeconds)
            ? reply.retryAfterSeconds
            : null;
        if (retryAfter !== null) summary.retryAfterSeconds = retryAfter;
        summary.results.push({ interviewId, status: 'limited', retryAfterSeconds: retryAfter });
      } else {
        summary.failedCount += 1;
        summary.results.push({ interviewId, status: reply?.status ?? 'unknown' });
      }
    }
  }

  return summary;
}

function formatReadingSummaryLine(summary) {
  const parts = [];
  if (summary.queuedCount > 0) {
    parts.push(`queued ${summary.queuedCount} ${summary.queuedCount === 1 ? 'reading' : 'readings'}`);
  }
  if (summary.existingCount > 0) {
    parts.push(`${summary.existingCount} already queued`);
  }
  if (summary.alreadyHasReadingCount > 0) {
    parts.push(`${summary.alreadyHasReadingCount} already had a reading`);
  }
  if (summary.limitedCount > 0) {
    const retryHint =
      summary.retryAfterSeconds !== null ? ` (retry after ${summary.retryAfterSeconds}s)` : '';
    parts.push(`${summary.limitedCount} rate-limited${retryHint}`);
  }
  if (summary.failedCount > 0) {
    parts.push(`${summary.failedCount} failed`);
  }
  return parts.length > 0 ? `Readings: ${parts.join(', ')}.\n` : 'Readings: none requested.\n';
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

  const resolvedFiles = await resolveInputFiles(opts.inputs);
  if (opts.outPath && resolvedFiles.length > 1) {
    throw new Error(
      `--out writes a single diarized JSON file, but ${resolvedFiles.length} input files were resolved. Use --out-dir <dir> instead.`,
    );
  }

  const hasAudio = resolvedFiles.some((file) => file.kind === 'audio');
  const provider = hasAudio ? (opts.provider ?? resolveDefaultProvider(undefined, env)) : opts.provider;
  const model = hasAudio
    ? (opts.model ?? (provider === 'openai' ? DEFAULT_OPENAI_MODEL : DEFAULT_GEMINI_MODEL))
    : opts.model;

  // Pre-check audio and transcript file sizes before auth, paid calls, or buffering full files.
  for (const file of resolvedFiles) {
    if (file.kind === 'audio') {
      const fileInfo = await stat(file.path);
      if (fileInfo.size === 0) {
        throw new Error(`Audio file is empty: ${file.path}.`);
      }
      if (provider === 'openai') {
        assertOpenAIAudioSize(fileInfo.size, file.path);
      }
    } else {
      await assertTranscriptFileSize(file.path);
    }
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

  const isBatch = resolvedFiles.length > 1;
  const processed = [];

  for (const file of resolvedFiles) {
    let segments;
    let format = 'json';
    let fileSourceLabel = null;
    let transcription = null;
    let sourceSha256;

    if (file.kind === 'audio') {
      const audioBytes = await readFile(file.path);
      sourceSha256 = createHash('sha256').update(audioBytes).digest('hex');

      if (provider === 'gemini') {
        const result = await (deps.transcribeWithGemini ?? transcribeWithGemini)({
          audioPath: file.path,
          mimeType: file.mimeType,
          apiKey: env.GEMINI_API_KEY,
          model,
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
          audioPath: file.path,
          mimeType: file.mimeType,
          fileSizeBytes: audioBytes.byteLength,
          audioBytes,
          apiKey: env.OPENAI_API_KEY,
          model,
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
      const rawBytes = await readFile(file.path);
      sourceSha256 = createHash('sha256').update(rawBytes).digest('hex');
      const parsed = await parseTranscriptFileBytes(rawBytes, file.path);
      format = parsed.format;
      fileSourceLabel = parsed.fileSourceLabel;
      segments = parsed.segments;
    }

    const customSourceForFile =
      opts.customSource && isBatch
        ? cleanSingleLine(`${opts.customSource} · ${path.basename(file.path)}`, MAX_SOURCE_LABEL_CHARS)
        : opts.customSource;

    const sourceLabel = buildSourceLabel({
      customSource: customSourceForFile,
      inputPath: file.path,
      fileSourceLabel,
      transcription,
    });

    processed.push({
      inputPath: file.path,
      format,
      segments,
      sourceLabel,
      sourceSha256,
      transcription,
    });
  }

  if (opts.outPath) {
    const single = processed[0];
    const outPayload = buildDiarizedOutput({ sourceLabel: single.sourceLabel, segments: single.segments });
    const outParent = path.dirname(path.resolve(opts.outPath));
    await mkdir(outParent, { recursive: true });
    await writeFile(opts.outPath, `${JSON.stringify(outPayload, null, 2)}\n`, 'utf8');
    stderr.write(`Wrote diarized transcript to ${opts.outPath} (${outPayload.turns.length} turns).\n`);
  } else if (opts.outDir) {
    await mkdir(opts.outDir, { recursive: true });
    const existingEntries = await readdir(opts.outDir);
    const outPaths = assignOutDirPaths(
      processed.map((entry) => entry.inputPath),
      opts.outDir,
      { existingPaths: existingEntries.map((name) => path.join(opts.outDir, name)) },
    );
    for (let i = 0; i < processed.length; i += 1) {
      const entry = processed[i];
      const outPayload = buildDiarizedOutput({ sourceLabel: entry.sourceLabel, segments: entry.segments });
      const writtenPath = await writeExclusiveOutDirFile(
        outPaths[i],
        `${JSON.stringify(outPayload, null, 2)}\n`,
        entry.inputPath,
      );
      stderr.write(`Wrote diarized transcript to ${writtenPath} (${outPayload.turns.length} turns).\n`);
    }
  }

  if (opts.dryRun) {
    if (opts.importMode) {
      for (const entry of processed) {
        mapAndMergeSegments(entry.segments, opts.speakerMapping, {
          format: entry.format,
          autoMap: opts.autoMap,
        });
      }
    }
    if (!isBatch) {
      const single = processed[0];
      stdout.write(
        formatDryRunSummary({
          sourceLabel: single.sourceLabel,
          segments: single.segments,
          mapping: opts.speakerMapping,
          autoMap: opts.autoMap,
          transcription: single.transcription,
        }),
      );
      return { exitCode: 0, sourceLabel: single.sourceLabel, segments: single.segments };
    }
    stdout.write(
      formatBatchDryRunSummary(processed, {
        mapping: opts.speakerMapping,
        autoMap: opts.autoMap,
      }),
    );
    return { exitCode: 0, items: processed };
  }

  if (opts.shouldPush) {
    // Validate & map every file upfront before writing anything to OpenInterviewer.
    const prepared = [];
    const validationErrors = [];
    for (const entry of processed) {
      try {
        const mapped = mapAndMergeSegments(entry.segments, opts.speakerMapping, {
          format: entry.format,
          autoMap: opts.autoMap,
        });
        const idempotencyKey = computeImportIdempotencyKey({
          audioSha256: entry.sourceSha256,
          speakerMapping: mapped.resolvedMapping,
          language: opts.language,
          conductedAt: opts.conductedAt,
          sourceLabel: entry.sourceLabel,
        });
        prepared.push({
          inputPath: entry.inputPath,
          idempotencyKey,
          language: opts.language,
          turns: mapped.turns,
          conductedAt: opts.conductedAt,
          sourceLabel: entry.sourceLabel,
          resolvedMapping: mapped.resolvedMapping,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        validationErrors.push(isBatch ? `${entry.inputPath}: ${detail}` : detail);
      }
    }

    if (validationErrors.length > 0) {
      throw new Error(validationErrors.join('\n'));
    }

    const seenKeys = new Map();
    for (const item of prepared) {
      const priorPath = seenKeys.get(item.idempotencyKey);
      if (priorPath) {
        throw new Error(
          `Duplicate transcript content detected ("${priorPath}" and "${item.inputPath}" produce the same idempotencyKey); remove the duplicate file before importing.`,
        );
      }
      seenKeys.set(item.idempotencyKey, item.inputPath);
    }

    if (!isBatch) {
      const single = prepared[0];
      const reply = await pushImportViaMcp({
        installationUrl: opts.installationUrl,
        accessToken,
        studyId: opts.studyId,
        idempotencyKey: single.idempotencyKey,
        language: single.language,
        turns: single.turns,
        conductedAt: single.conductedAt,
        sourceLabel: single.sourceLabel,
        fetchImpl: deps.fetchImpl,
      });
      const replaySuffix = reply.replayed ? ' (replayed existing import)' : '';
      stdout.write(
        `Imported Interview ${reply.interview?.number ?? '?'} (${reply.interview?.id ?? 'unknown'})${replaySuffix}.\n`,
      );

      let readingSummary = null;
      if (opts.requestReading && reply.interview?.id) {
        readingSummary = await requestReadingsViaMcp({
          installationUrl: opts.installationUrl,
          accessToken,
          studyId: opts.studyId,
          interviewIds: [reply.interview.id],
          fetchImpl: deps.fetchImpl,
        });
        stdout.write(formatReadingSummaryLine(readingSummary));
        for (const r of readingSummary.results) {
          if (r.status !== 'accepted' && r.status !== 'existing' && r.status !== 'state-changed' && r.status !== 'limited') {
            stderr.write(`Reading request failed for ${r.interviewId}: ${r.error ?? r.status}\n`);
          }
        }
      }

      const exitCode = readingSummary && readingSummary.failedCount > 0 ? 1 : 0;
      return {
        exitCode,
        reply,
        idempotencyKey: single.idempotencyKey,
        ...(readingSummary ? { readingSummary } : {}),
      };
    }

    const batchReply = await pushBatchImportViaMcp({
      installationUrl: opts.installationUrl,
      accessToken,
      studyId: opts.studyId,
      language: opts.language,
      items: prepared,
      fetchImpl: deps.fetchImpl,
      hasAudio,
    });

    const replayNote = batchReply.replayedCount > 0 ? `, ${batchReply.replayedCount} replayed` : '';
    const failNote = batchReply.failedCount > 0 ? `, ${batchReply.failedCount} failed` : '';
    const chunkNote =
      batchReply.chunks > 1 ? ` across ${batchReply.chunks} requests` : '';
    stdout.write(
      `Imported ${batchReply.importedCount}/${prepared.length} interviews${replayNote}${failNote}${chunkNote}.\n`,
    );
    for (const itemResult of batchReply.results) {
      const source = prepared[itemResult.index]?.sourceLabel ?? prepared[itemResult.index]?.inputPath ?? `#${itemResult.index + 1}`;
      if (itemResult.status === 'imported') {
        const suffix = itemResult.replayed ? ' (replayed)' : '';
        stdout.write(
          `  - Interview ${itemResult.interview?.number ?? '?'} (${itemResult.interview?.id ?? 'unknown'}): ${source}${suffix}\n`,
        );
      } else {
        stderr.write(`  - Failed (${itemResult.status}): ${source}\n`);
      }
    }

    let readingSummary = null;
    if (opts.requestReading) {
      const importedIds = batchReply.results
        .filter((r) => r.status === 'imported' && typeof r.interview?.id === 'string' && r.interview.id.length > 0)
        .map((r) => r.interview.id);
      readingSummary = await requestReadingsViaMcp({
        installationUrl: opts.installationUrl,
        accessToken,
        studyId: opts.studyId,
        interviewIds: importedIds,
        fetchImpl: deps.fetchImpl,
      });
      stdout.write(formatReadingSummaryLine(readingSummary));
      for (const r of readingSummary.results) {
        if (r.status !== 'accepted' && r.status !== 'existing' && r.status !== 'state-changed' && r.status !== 'limited') {
          stderr.write(`Reading request failed for ${r.interviewId}: ${r.error ?? r.status}\n`);
        }
      }
    }

    const exitCode =
      batchReply.failedCount > 0 || (readingSummary && readingSummary.failedCount > 0) ? 1 : 0;

    return {
      exitCode,
      batchReply,
      items: prepared,
      ...(readingSummary ? { readingSummary } : {}),
    };
  }

  if (!isBatch) {
    return { exitCode: 0, sourceLabel: processed[0].sourceLabel, segments: processed[0].segments };
  }
  return { exitCode: 0, items: processed };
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
