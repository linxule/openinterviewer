import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createZipStream } from '@/lib/export/zipStream';
import { parseTranscriptSource } from '@/lib/import/parseTranscript';
import {
  assertOpenAIAudioSize,
  assertTranscriptFileSize,
  assignOutDirPaths,
  buildDiarizedOutput,
  buildGeminiDiarizationRequest,
  buildMcpBatchImportRequest,
  buildMcpImportRequest,
  buildMcpReadingBatchRequest,
  buildOpenAIDiarizationRequest,
  buildSourceLabel,
  chunkBatchImportItems,
  CLI_TRANSCRIPT_FILE_EXTENSIONS,
  computeImportIdempotencyKey,
  computeReadingIdempotencyKey,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  formatBatchDryRunSummary,
  formatDryRunSummary,
  mapAndMergeSegments,
  MAX_BATCH_IMPORT_ITEMS,
  MAX_DOCX_BYTES,
  MAX_TEXT_TRANSCRIPT_FILE_BYTES,
  MCP_MAX_BODY_BYTES,
  MCP_MAX_JSONRPC_BATCH,
  OPENAI_MAX_AUDIO_BYTES,
  parseCliArgs,
  parseConductedAt,
  parsePreDiarizedTranscript,
  parseSpeakerMapSpec,
  parseTranscriptFileBytes,
  pushBatchImportViaMcp,
  pushImportViaMcp,
  requestReadingsViaMcp,
  resolveAccessToken,
  resolveInputFiles,
  runCli,
  transcribeWithGemini,
  transcribeWithOpenAI,
  USAGE,
  validatePersonalAccessToken,
} from '../../scripts/transcribe-import.mjs';

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.synthetic-signature`;
}

const PERSONAL_JWT = makeJwt({ email: 'researcher@example.edu', exp: 2_000_000_000 });
const SERVICE_JWT = makeJwt({ common_name: 'operator-service-token', exp: 2_000_000_000 });

describe('scripts/transcribe-import.mjs CLI argument validation and help', () => {
  it('documents direct local BYOK provider calls in --help output', () => {
    expect(USAGE).toContain('directly from the researcher\'s machine');
    expect(USAGE).toContain('finally');
    expect(USAGE).toContain('OI_ACCESS_TOKEN');
  });

  it('defaults to gemini (gemini-4-neon) when GEMINI_API_KEY is set and openai when only OPENAI_API_KEY is set', () => {
    const geminiDefault = parseCliArgs(['field.m4a', '--dry-run'], { GEMINI_API_KEY: 'g-key' });
    expect(geminiDefault).toMatchObject({
      help: false,
      audioPath: 'field.m4a',
      audioMimeType: 'audio/mp4',
      provider: 'gemini',
      model: DEFAULT_GEMINI_MODEL,
      dryRun: true,
    });

    const openaiDefault = parseCliArgs(['field.mp3', '--dry-run'], { OPENAI_API_KEY: 'o-key' });
    expect(openaiDefault).toMatchObject({
      provider: 'openai',
      model: DEFAULT_OPENAI_MODEL,
      audioMimeType: 'audio/mpeg',
    });
  });

  it('rejects credentials passed as CLI flags so tokens never leak in ps', () => {
    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--token', PERSONAL_JWT], {}),
    ).toThrow(/Never pass credentials via CLI flag/i);
    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--access-token=secret'], {}),
    ).toThrow(/Never pass credentials via CLI flag/i);
    expect(() =>
      parseCliArgs(['field.m4a', '--api-key', 'secret'], {}),
    ).toThrow(/Never pass credentials via CLI flag/i);
  });

  it('validates inputs, output flags, --conducted-at, --request-reading, and --import prerequisites', () => {
    expect(() => parseCliArgs([], {})).toThrow(/Provide at least one audio file, transcript file, directory, or --input-transcript/);

    // Positional transcript files, multiple inputs, and mixing audio + repeated --input-transcript are allowed.
    const mixed = parseCliArgs(
      ['a.m4a', 'notes.txt', '--input-transcript', 'b.json', '--input-transcript', 'c.md', '--dry-run'],
      { GEMINI_API_KEY: 'g-key' },
    );
    expect(mixed.inputs).toEqual([
      { path: 'a.m4a', explicitTranscript: false },
      { path: 'notes.txt', explicitTranscript: false },
      { path: 'b.json', explicitTranscript: true },
      { path: 'c.md', explicitTranscript: true },
    ]);

    expect(() => parseCliArgs(['a.md', 'b.md', '--out', 'single.json'], {})).toThrow(/--out-dir/);
    expect(() => parseCliArgs(['a.md', '--out', 'single.json', '--out-dir', 'out'], {})).toThrow(/not both/);
    expect(() => parseCliArgs(['a.md', '--request-reading'], {})).toThrow(/--request-reading requires --import/);

    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--import'], {}),
    ).toThrow(/--import requires --language/);
    // --map is no longer required upfront because recognized speaker roles resolve automatically after parsing.
    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--import', '--language', 'en'], {}),
    ).toThrow(/--import requires --url/);
    expect(() =>
      parseCliArgs(
        [
          '--input-transcript',
          'a.json',
          '--import',
          '--language',
          'en',
          '--url',
          'http://remote.example.com',
        ],
        {},
      ),
    ).toThrow(/https:\/\//);

    const noMapImport = parseCliArgs(
      [
        'notes.md',
        '--import',
        '--request-reading',
        '--language',
        'en',
        '--url',
        'https://interviews.example.org',
        '--study',
        'study-1',
      ],
      {},
    );
    expect(noMapImport).toMatchObject({
      inputTranscriptPath: 'notes.md',
      speakerMapping: null,
      autoMap: false,
      shouldPush: true,
      requestReading: true,
    });

    expect(parseConductedAt('2026-12-18')).toBe(Date.UTC(2026, 11, 18, 12, 0, 0, 0));
    expect(parseConductedAt('2026-12-18T14:30:00Z')).toBe(Date.UTC(2026, 11, 18, 14, 30, 0, 0));
    expect(() => parseConductedAt('2026-02-30')).toThrow(/Invalid --conducted-at/);
    expect(() => parseConductedAt('last tuesday')).toThrow(/Invalid --conducted-at/);
  });
});

describe('Gemini BYOK transcription & File API cleanup', () => {
  it('uploads audio, waits for ACTIVE state, requests structured verbatim utterances, and deletes the file in finally', async () => {
    const deleteCalls: Array<{ name: string }> = [];
    const generateCalls: unknown[] = [];
    let pollCount = 0;

    const fakeClient = {
      files: {
        upload: vi.fn(async () => ({
          name: 'files/audio-123',
          uri: 'https://generativelanguage.googleapis.com/v1beta/files/audio-123',
          mimeType: 'audio/mp4',
          state: 'PROCESSING',
        })),
        get: vi.fn(async () => {
          pollCount += 1;
          return {
            name: 'files/audio-123',
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/audio-123',
            mimeType: 'audio/mp4',
            state: 'ACTIVE',
          };
        }),
        delete: vi.fn(async (params: { name: string }) => {
          deleteCalls.push(params);
          return {};
        }),
      },
      models: {
        generateContent: vi.fn(async (req: unknown) => {
          generateCalls.push(req);
          return {
            modelVersion: 'gemini-4-neon-001',
            text: JSON.stringify([
              { speaker: 'Speaker 1', timestamp: '00:00', text: 'How did the ward handle the shift change?' },
              { speaker: 'Speaker 2', timestamp: '00:06', text: 'We walked every bedside together.' },
            ]),
          };
        }),
      },
    };

    const result = await transcribeWithGemini({
      audioPath: '/tmp/ward-interview.m4a',
      mimeType: 'audio/mp4',
      model: DEFAULT_GEMINI_MODEL,
      language: 'en',
      client: fakeClient,
      sleep: async () => {},
    });

    expect(pollCount).toBe(1);
    expect(deleteCalls).toEqual([{ name: 'files/audio-123' }]);
    expect(result).toEqual({
      provider: 'gemini',
      requestedModel: DEFAULT_GEMINI_MODEL,
      servedModel: 'gemini-4-neon-001',
      segments: [
        {
          speaker: 'Speaker 1',
          timestamp: '00:00',
          offsetMs: 0,
          text: 'How did the ward handle the shift change?',
        },
        {
          speaker: 'Speaker 2',
          timestamp: '00:06',
          offsetMs: 6_000,
          text: 'We walked every bedside together.',
        },
      ],
    });

    const sentReq = generateCalls[0] as ReturnType<typeof buildGeminiDiarizationRequest>;
    expect(sentReq.model).toBe(DEFAULT_GEMINI_MODEL);
    expect(sentReq.config.responseMimeType).toBe('application/json');
    expect(sentReq.config.responseJsonSchema).toBeDefined();
  });

  it('ALWAYS deletes the uploaded Gemini file in finally even when generateContent throws', async () => {
    const deleteFn = vi.fn(async () => ({}));
    const fakeClient = {
      files: {
        upload: vi.fn(async () => ({
          name: 'files/audio-must-delete',
          uri: 'https://generativelanguage.googleapis.com/v1beta/files/audio-must-delete',
          mimeType: 'audio/mpeg',
          state: 'ACTIVE',
        })),
        delete: deleteFn,
      },
      models: {
        generateContent: vi.fn(async () => {
          throw new Error('Upstream 503 overloaded');
        }),
      },
    };

    await expect(
      transcribeWithGemini({
        audioPath: '/tmp/sensitive.mp3',
        mimeType: 'audio/mpeg',
        client: fakeClient,
      }),
    ).rejects.toThrow('Upstream 503 overloaded');

    expect(deleteFn).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledWith({ name: 'files/audio-must-delete' });
  });

  it('ALWAYS deletes the uploaded Gemini file in finally when Gemini file processing enters FAILED state', async () => {
    const deleteFn = vi.fn(async () => ({}));
    const fakeClient = {
      files: {
        upload: vi.fn(async () => ({
          name: 'files/audio-failed',
          uri: 'https://generativelanguage.googleapis.com/v1beta/files/audio-failed',
          mimeType: 'audio/wav',
          state: 'FAILED',
          error: { message: 'corrupt header' },
        })),
        delete: deleteFn,
      },
      models: {
        generateContent: vi.fn(),
      },
    };

    await expect(
      transcribeWithGemini({
        audioPath: '/tmp/broken.wav',
        mimeType: 'audio/wav',
        client: fakeClient,
      }),
    ).rejects.toThrow(/corrupt header/);

    expect(deleteFn).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledWith({ name: 'files/audio-failed' });
    expect(fakeClient.models.generateContent).not.toHaveBeenCalled();
  });
});

describe('OpenAI BYOK transcription constraints', () => {
  it('pre-checks the 25 MB upload limit before invoking the OpenAI client', async () => {
    expect(() => assertOpenAIAudioSize(OPENAI_MAX_AUDIO_BYTES, 'ok.mp3')).not.toThrow();
    expect(() => assertOpenAIAudioSize(OPENAI_MAX_AUDIO_BYTES + 1, 'too-big.mp3')).toThrow(
      /exceeds OpenAI's 25 MB upload limit/,
    );

    const createFn = vi.fn();
    await expect(
      transcribeWithOpenAI({
        audioPath: '/tmp/huge.m4a',
        mimeType: 'audio/mp4',
        fileSizeBytes: OPENAI_MAX_AUDIO_BYTES + 1024,
        client: { audio: { transcriptions: { create: createFn } } },
        toFileImpl: vi.fn(),
      }),
    ).rejects.toThrow(/25 MB/);

    expect(createFn).not.toHaveBeenCalled();
  });

  it('builds a valid gpt-4o-transcribe-diarize request with diarized_json + chunking_strategy auto and without unsupported options', async () => {
    const req = buildOpenAIDiarizationRequest({ file: { name: 'a.mp3' }, language: 'zh' });
    expect(req).toEqual({
      file: { name: 'a.mp3' },
      model: 'gpt-4o-transcribe-diarize',
      response_format: 'diarized_json',
      chunking_strategy: 'auto',
      language: 'zh',
    });
    expect(Object.hasOwn(req, 'prompt')).toBe(false);
    expect(Object.hasOwn(req, 'timestamp_granularities')).toBe(false);

    const createFn = vi.fn(async () => ({
      duration: 9.5,
      task: 'transcribe',
      text: 'Hello. Hi.',
      segments: [
        { id: 'seg_0', start: 0, end: 2.1, speaker: 'A', text: 'Hello.', type: 'transcript.text.segment' },
        { id: 'seg_1', start: 2.5, end: 5.0, speaker: null, text: 'Hi.', type: 'transcript.text.segment' },
      ],
    }));

    const result = await transcribeWithOpenAI({
      audioPath: '/tmp/clip.mp3',
      mimeType: 'audio/mpeg',
      audioBytes: Buffer.from('synthetic-mp3-bytes'),
      client: { audio: { transcriptions: { create: createFn } } },
      toFileImpl: async (_bytes: Uint8Array, name: string) => ({ name }),
    });

    expect(createFn).toHaveBeenCalledWith({
      file: { name: 'clip.mp3' },
      model: 'gpt-4o-transcribe-diarize',
      response_format: 'diarized_json',
      chunking_strategy: 'auto',
    });
    expect(result.servedModel).toBeNull();
    expect(result.segments).toEqual([
      { speaker: 'A', text: 'Hello.', timestamp: '0:00', offsetMs: 0 },
      { speaker: 'Unknown', text: 'Hi.', timestamp: '0:02', offsetMs: 2_500 },
    ]);
  });
});

describe('speaker mapping, merging, provenance, diarized JSON round-trip, and idempotency', () => {
  it('parses speaker mappings, merges adjacent turns preserving opening offsetMs (and null when untimed), and validates bounds', () => {
    const mapping = parseSpeakerMapSpec([
      'Speaker 1=interviewer,Observer=omit',
      'Speaker 2=participant',
    ]);
    expect(mapping).toEqual({
      'Speaker 1': 'interviewer',
      Observer: 'omit',
      'Speaker 2': 'participant',
    });

    expect(() => parseSpeakerMapSpec('Speaker 1=moderator')).toThrow(/Invalid role/);
    expect(() => parseSpeakerMapSpec('A=interviewer,A=participant')).toThrow(/Conflicting/);

    const merged = mapAndMergeSegments(
      [
        { speaker: 'Speaker 1', text: 'Opening question.', timestamp: '0:00', offsetMs: 0 },
        { speaker: 'Speaker 1', text: 'Second sentence.', timestamp: '0:04', offsetMs: 4_000 },
        { speaker: 'Observer', text: '[door closes]', timestamp: '0:06', offsetMs: 6_000 },
        { speaker: 'Speaker 2', text: 'Untimed start.', timestamp: null, offsetMs: null },
        { speaker: 'Speaker 2', text: 'Timed follow-up.', timestamp: '0:15', offsetMs: 15_000 },
      ],
      mapping,
      { format: 'json' },
    );

    expect(merged.participantTurns).toBe(1);
    expect(merged.turns).toEqual([
      {
        role: 'interviewer',
        speaker: 'Speaker 1',
        text: 'Opening question.\n\nSecond sentence.',
        offsetMs: 0,
      },
      {
        role: 'participant',
        speaker: 'Speaker 2',
        text: 'Untimed start.\n\nTimed follow-up.',
        offsetMs: null,
      },
    ]);

    expect(() =>
      mapAndMergeSegments([{ speaker: 'Unmapped', text: 'Hi', timestamp: null, offsetMs: null }], mapping),
    ).toThrow(/Unmapped speaker/);
    expect(() =>
      mapAndMergeSegments([{ speaker: 'Speaker 1', text: 'Only interviewer', timestamp: null, offsetMs: null }], mapping),
    ).toThrow(/at least one participant turn/);
  });

  it('appends transcriber attribution without claiming a served slug unless distinct, and produces --out JSON compatible with parseTranscriptSource', () => {
    expect(
      buildSourceLabel({
        customSource: 'Field audio',
        inputPath: '/recordings/site-a.m4a',
        transcription: { provider: 'gemini', requestedModel: 'gemini-4-neon', servedModel: 'gemini-4-neon-001' },
      }),
    ).toBe('Field audio · transcribed by gemini:gemini-4-neon, served gemini-4-neon-001');

    expect(
      buildSourceLabel({
        customSource: 'Field audio',
        inputPath: '/recordings/site-a.m4a',
        transcription: { provider: 'gemini', requestedModel: 'gemini-4-neon', servedModel: 'gemini-4-neon' },
      }),
    ).toBe('Field audio · transcribed by gemini:gemini-4-neon');

    expect(
      buildSourceLabel({
        customSource: null,
        inputPath: '/recordings/site-a.m4a',
        transcription: { provider: 'openai', requestedModel: 'gpt-4o-transcribe-diarize', servedModel: null },
      }),
    ).toBe('site-a.m4a (transcribed by openai:gpt-4o-transcribe-diarize)');

    const output = buildDiarizedOutput({
      sourceLabel: 'Field audio · transcribed by gemini:gemini-4-neon',
      segments: [
        { speaker: 'Speaker 1', timestamp: '0:00', offsetMs: 0, text: 'Tell me about your morning.' },
        { speaker: 'Speaker 2', timestamp: '0:09', offsetMs: 9_000, text: 'We checked the paper schedule first.' },
      ],
    });
    const reparsed = parseTranscriptSource(JSON.stringify(output));
    expect(reparsed).toEqual({
      ok: true,
      format: 'json',
      sourceLabel: 'Field audio · transcribed by gemini:gemini-4-neon',
      speakers: ['Speaker 1', 'Speaker 2'],
      segments: [
        { speaker: 'Speaker 1', timestamp: '0:00', offsetMs: 0, text: 'Tell me about your morning.' },
        { speaker: 'Speaker 2', timestamp: '0:09', offsetMs: 9_000, text: 'We checked the paper schedule first.' },
      ],
    });
  });

  it('computes a deterministic SHA-256 idempotencyKey independent of speaker mapping key order', () => {
    const sha = 'a'.repeat(64);
    const key1 = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { 'Speaker 1': 'interviewer', 'Speaker 2': 'participant' },
      language: 'en',
    });
    const key2 = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { 'Speaker 2': 'participant', 'Speaker 1': 'interviewer' },
      language: 'en',
    });
    const keyDifferentLang = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { 'Speaker 1': 'interviewer', 'Speaker 2': 'participant' },
      language: 'fr',
    });

    expect(key1).toMatch(/^[0-9a-f]{64}$/);
    expect(key1).toBe(key2);
    expect(key1).not.toBe(keyDifferentLang);
  });

  it('formats a readable dry-run summary including speaker counts, offsets, and sample turns', () => {
    const summary = formatDryRunSummary({
      sourceLabel: 'field.m4a (transcribed by gemini:gemini-4-neon)',
      transcription: { provider: 'gemini', requestedModel: 'gemini-4-neon', servedModel: null },
      segments: [
        { speaker: 'Speaker 1', timestamp: '0:00', offsetMs: 0, text: 'First question?' },
        { speaker: 'Speaker 2', timestamp: '1:15', offsetMs: 75_000, text: 'Detailed answer.' },
      ],
    });
    expect(summary).toContain('0:00 – 1:15');
    expect(summary).toContain('Transcriber: gemini:gemini-4-neon');
    expect(summary).not.toContain('served');
    expect(summary).toContain('Speaker 1 (1 turn)');
    expect(summary).toContain('Speaker 2 (1 turn)');
    expect(summary).toContain('[1:15] Speaker 2: Detailed answer.');
  });
});

describe('Cloudflare Access personal JWT auth and /mcp JSON-RPC push', () => {
  it('resolves personal JWT from OI_ACCESS_TOKEN, --token-stdin, or --use-cloudflared and rejects service tokens', async () => {
    expect(await resolveAccessToken({ env: { OI_ACCESS_TOKEN: PERSONAL_JWT } })).toBe(PERSONAL_JWT);
    expect(
      await resolveAccessToken({
        env: {},
        tokenStdin: true,
        readStdin: async () => `${PERSONAL_JWT}\n`,
      }),
    ).toBe(PERSONAL_JWT);
    expect(
      await resolveAccessToken({
        env: {},
        useCloudflared: true,
        installationUrl: 'https://interviews.example.org',
        runCloudflared: (url: string) => {
          expect(url).toBe('https://interviews.example.org');
          return `${PERSONAL_JWT}\n`;
        },
      }),
    ).toBe(PERSONAL_JWT);

    await expect(
      resolveAccessToken({
        env: { CF_ACCESS_CLIENT_ID: 'id.access', CF_ACCESS_CLIENT_SECRET: 'secret' },
      }),
    ).rejects.toThrow(/personal researcher Cloudflare Access JWT/);

    expect(() =>
      validatePersonalAccessToken(
        JSON.stringify({ CF_ACCESS_CLIENT_ID: 'id.access', CF_ACCESS_CLIENT_SECRET: 'secret' }),
      ),
    ).toThrow(/personal researcher Cloudflare Access JWT/);

    expect(() => validatePersonalAccessToken('client-id:client-secret')).toThrow(
      /personal researcher Cloudflare Access JWT/,
    );

    expect(() => validatePersonalAccessToken(SERVICE_JWT)).toThrow(
      /personal researcher Cloudflare Access JWT/,
    );
  });

  it('sends both cf-access-token and Authorization: Bearer with redirect: manual and tools/call call_operation payload', async () => {
    const req = buildMcpImportRequest({
      installationUrl: 'https://interviews.example.org/',
      accessToken: PERSONAL_JWT,
      studyId: 'study-123',
      idempotencyKey: 'b'.repeat(64),
      language: 'en',
      turns: [
        { role: 'interviewer', speaker: 'Speaker 1', text: 'How did it go?', offsetMs: 0 },
        { role: 'participant', speaker: 'Speaker 2', text: 'Smooth once we printed charts.', offsetMs: 4_500 },
      ],
      conductedAt: Date.UTC(2026, 11, 18, 12, 0, 0, 0),
      sourceLabel: 'Ward audio · transcribed by gemini:gemini-4-neon',
    });

    expect(req.url).toBe('https://interviews.example.org/mcp');
    expect(req.init.method).toBe('POST');
    expect(req.init.redirect).toBe('manual');
    expect(req.init.headers['cf-access-token']).toBe(PERSONAL_JWT);
    expect(req.init.headers.Authorization).toBe(`Bearer ${PERSONAL_JWT}`);
    expect(req.payload).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'call_operation',
        arguments: {
          operation: 'importInterview',
          input: {
            studyId: 'study-123',
            idempotencyKey: 'b'.repeat(64),
            language: 'en',
            turns: [
              { role: 'interviewer', speaker: 'Speaker 1', text: 'How did it go?', offsetMs: 0 },
              { role: 'participant', speaker: 'Speaker 2', text: 'Smooth once we printed charts.', offsetMs: 4_500 },
            ],
            conductedAt: Date.UTC(2026, 11, 18, 12, 0, 0, 0),
            sourceLabel: 'Ward audio · transcribed by gemini:gemini-4-neon',
          },
        },
      },
    });
  });

  it('explicitly reports 302/303 Cloudflare Access redirects and parses successful /mcp importInterview replies', async () => {
    const redirectFetch = vi.fn(async () => ({
      status: 302,
      ok: false,
      headers: new Headers({
        location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/interviews.example.org',
      }),
    }));

    await expect(
      pushImportViaMcp({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-123',
        idempotencyKey: 'c'.repeat(64),
        language: 'en',
        turns: [{ role: 'participant', speaker: 'P1', text: 'Hello', offsetMs: 0 }],
        fetchImpl: redirectFetch,
      }),
    ).rejects.toThrow(/Cloudflare Access redirected the \/mcp request with HTTP 302/);

    const okFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return {
        status: 200,
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          jsonrpc: '2.0',
          id: 1,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'imported',
                  interview: { id: 'interview-1', number: 4 },
                  replayed: false,
                }),
              },
            ],
          },
        }),
      };
    });

    const redirect303Fetch = vi.fn(async () => ({
      status: 303,
      ok: false,
      headers: new Headers({ location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' }),
    }));
    await expect(
      pushImportViaMcp({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-123',
        idempotencyKey: 'c'.repeat(64),
        language: 'en',
        turns: [{ role: 'participant', speaker: 'P1', text: 'Hello', offsetMs: 0 }],
        fetchImpl: redirect303Fetch,
      }),
    ).rejects.toThrow(/HTTP 303/);

    const reply = await pushImportViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-123',
      idempotencyKey: 'c'.repeat(64),
      language: 'en',
      turns: [{ role: 'participant', speaker: 'P1', text: 'Hello', offsetMs: 0 }],
      fetchImpl: okFetch,
    });
    expect(reply).toEqual({
      status: 'imported',
      interview: { id: 'interview-1', number: 4 },
      replayed: false,
    });
  });

  it('admits /mcp requests above 256 KiB up to 2 MiB and rejects requests exceeding 2 MiB before sending', () => {
    expect(MCP_MAX_BODY_BYTES).toBe(2 * 1024 * 1024);

    const aboveOldCap = Array.from({ length: 16 }, () => ({
      role: 'participant' as const,
      speaker: 'P1',
      text: 'x'.repeat(19_000),
      offsetMs: 1_000,
    }));
    const mediumReq = buildMcpImportRequest({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-123',
      idempotencyKey: 'd'.repeat(64),
      language: 'en',
      turns: aboveOldCap,
    });
    expect(Buffer.byteLength(mediumReq.init.body, 'utf8')).toBeGreaterThan(256 * 1024);
    expect(Buffer.byteLength(mediumReq.init.body, 'utf8')).toBeLessThanOrEqual(MCP_MAX_BODY_BYTES);

    const overTwoMiB = Array.from({ length: 115 }, () => ({
      role: 'participant' as const,
      speaker: 'P1',
      text: 'x'.repeat(19_000),
      offsetMs: null,
    }));
    expect(Buffer.byteLength(JSON.stringify(overTwoMiB), 'utf8')).toBeGreaterThan(MCP_MAX_BODY_BYTES);
    expect(() =>
      buildMcpImportRequest({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-123',
        idempotencyKey: 'd'.repeat(64),
        language: 'en',
        turns: overTwoMiB,
      }),
    ).toThrow(/2 MiB/);
  });

  it('imports a pre-diarized WhisperX JSON file via runCli without calling any audio provider and writes --out JSON', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-test-'));
    try {
      const whisperPath = path.join(dir, 'whisperx.json');
      const outPath = path.join(dir, 'clean.json');
      await writeFile(
        whisperPath,
        JSON.stringify({
          segments: [
            { start: 0, end: 2.0, speaker: 'SPEAKER_00', text: 'How did the workshop go?' },
            { start: 3.5, end: 7.0, speaker: null, text: 'Unaligned aside.' },
            { start: 8.2, end: 14.0, speaker: 'SPEAKER_01', text: 'People shared frank stories.' },
          ],
        }),
        'utf8',
      );

      // Verify pre-diarized parser handles VTT as well.
      const vttParsed = parsePreDiarizedTranscript(
        'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Host>Welcome</v>\n',
        'call.vtt',
      );
      expect(vttParsed.segments).toEqual([
        { speaker: 'Host', text: 'Welcome', timestamp: '00:00:01.000', offsetMs: 1_000 },
      ]);

      const fetched: Array<{ url: string; init: RequestInit | undefined }> = [];
      let stdoutText = '';
      let stderrText = '';
      const audioSpy = vi.fn();

      const res = await runCli(
        [
          '--input-transcript',
          whisperPath,
          '--out',
          outPath,
          '--import',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-field',
          '--language',
          'en',
          '--map',
          'SPEAKER_00=interviewer,SPEAKER_01=participant,Unknown=omit',
          '--conducted-at',
          '2026-12-18',
          '--source',
          'Workshop room B',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { stdoutText += chunk; } },
          stderr: { write: (chunk: string) => { stderrText += chunk; } },
          transcribeWithGemini: audioSpy,
          transcribeWithOpenAI: audioSpy,
          fetchImpl: async (url: string, init?: RequestInit) => {
            fetched.push({ url, init });
            return {
              status: 200,
              ok: true,
              headers: new Headers(),
              json: async () => ({
                jsonrpc: '2.0',
                id: 1,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 'imported',
                        interview: { id: 'interview-99', number: 7 },
                        replayed: false,
                      }),
                    },
                  ],
                },
              }),
            };
          },
        },
      );

      expect(audioSpy).not.toHaveBeenCalled();
      expect(res.exitCode).toBe(0);
      expect(stdoutText).toContain('Imported Interview 7 (interview-99).');
      expect(stderrText).toContain('Wrote diarized transcript');

      const written = JSON.parse(await readFile(outPath, 'utf8'));
      expect(written.sourceLabel).toBe('Workshop room B');
      expect(written.turns).toHaveLength(3);
      expect(written.turns[0]).toEqual({
        speaker: 'SPEAKER_00',
        timestamp: '0:00',
        offsetMs: 0,
        text: 'How did the workshop go?',
      });

      expect(fetched).toHaveLength(1);
      expect(fetched[0].url).toBe('https://interviews.example.org/mcp');
      expect(fetched[0].init?.redirect).toBe('manual');
      const sentBody = JSON.parse(String(fetched[0].init?.body));
      expect(sentBody.params.arguments.input.turns).toEqual([
        { role: 'interviewer', speaker: 'SPEAKER_00', text: 'How did the workshop go?', offsetMs: 0 },
        { role: 'participant', speaker: 'SPEAKER_01', text: 'People shared frank stories.', offsetMs: 8_200 },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects service-token auth before starting paid audio transcription when --import is set', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-auth-'));
    try {
      const audioPath = path.join(dir, 'interview.m4a');
      await writeFile(audioPath, Buffer.from('fake-audio-bytes'));
      const geminiSpy = vi.fn();

      await expect(
        runCli(
          [
            audioPath,
            '--provider',
            'gemini',
            '--import',
            '--url',
            'https://interviews.example.org',
            '--study',
            'study-1',
            '--language',
            'en',
            '--map',
            'Speaker 1=interviewer,Speaker 2=participant',
          ],
          {
            env: {
              GEMINI_API_KEY: 'test-key',
              CF_ACCESS_CLIENT_ID: 'svc-id.access',
              CF_ACCESS_CLIENT_SECRET: 'svc-secret',
            },
            transcribeWithGemini: geminiSpy,
          },
        ),
      ).rejects.toThrow(/personal researcher Cloudflare Access JWT/);

      expect(geminiSpy).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('shared parseTranscript parity (.md/.txt, CJK roles, opaque fail-closed vs --auto-map)', () => {
  it('parses English .md and CJK .txt transcripts and auto-resolves recognized role labels without --map', () => {
    const md = [
      '**Interviewer:** What changed after the new handoff form?',
      '**Participant:** Nurses stopped rewriting notes on paper.',
      '**System:** Recording paused briefly.',
    ].join('\n\n');
    const parsedMd = parsePreDiarizedTranscript(md, 'ward-notes.md');
    expect(parsedMd.format).toBe('markdown');
    expect(parsedMd.speakers).toEqual(['Interviewer', 'Participant', 'System']);

    const mergedMd = mapAndMergeSegments(parsedMd.segments, null, { format: parsedMd.format });
    expect(mergedMd.resolvedMapping).toEqual({
      Interviewer: 'interviewer',
      Participant: 'participant',
      System: 'omit',
    });
    expect(mergedMd.turns).toEqual([
      { role: 'interviewer', speaker: 'Interviewer', text: 'What changed after the new handoff form?', offsetMs: null },
      { role: 'participant', speaker: 'Participant', text: 'Nurses stopped rewriting notes on paper.', offsetMs: null },
    ]);

    const cjk = '访谈者：今天的工作流程顺利吗？\n受访者：交接班比以前清楚很多。\n';
    const parsedCjk = parsePreDiarizedTranscript(cjk, 'interview-cn.txt');
    expect(parsedCjk.format).toBe('markdown');
    expect(parsedCjk.speakers).toEqual(['访谈者', '受访者']);

    const mergedCjk = mapAndMergeSegments(parsedCjk.segments, null, { format: parsedCjk.format });
    expect(mergedCjk.resolvedMapping).toEqual({
      访谈者: 'interviewer',
      受访者: 'participant',
    });
    expect(mergedCjk.participantTurns).toBe(1);

    // .txt containing raw WebVTT auto-detects as VTT via formatHintFromFileName -> undefined.
    const vttInTxt = parsePreDiarizedTranscript(
      'WEBVTT\n\n00:00:02.000 --> 00:00:05.000\n<v Interviewer>Welcome</v>\n',
      'zoom-export.txt',
    );
    expect(vttInTxt.format).toBe('vtt');
    expect(vttInTxt.segments[0].offsetMs).toBe(2_000);
  });

  it('fails closed on opaque speakers without --map and resolves positionally only when --auto-map is passed', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-opaque-'));
    try {
      const mdPath = path.join(dir, 'field.md');
      await writeFile(
        mdPath,
        'Speaker 1: How do you prepare for night shifts?\nAlice: I review the ward board first.\n',
        'utf8',
      );

      const fetchSpy = vi.fn();
      await expect(
        runCli(
          [
            mdPath,
            '--import',
            '--url',
            'https://interviews.example.org',
            '--study',
            'study-1',
            '--language',
            'en',
          ],
          {
            env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
            fetchImpl: fetchSpy,
          },
        ),
      ).rejects.toThrow(/Unmapped speaker\(s\): "Speaker 1", "Alice"/);
      expect(fetchSpy).not.toHaveBeenCalled();

      let stdoutText = '';
      const okFetch = vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => ({
          jsonrpc: '2.0',
          id: 1,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'imported',
                  interview: { id: 'int-auto-1', number: 2 },
                  replayed: false,
                }),
              },
            ],
          },
        }),
      }));

      const res = await runCli(
        [
          mdPath,
          '--import',
          '--auto-map',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-1',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { stdoutText += chunk; } },
          fetchImpl: okFetch,
        },
      );

      expect(res.exitCode).toBe(0);
      expect(stdoutText).toContain('Imported Interview 2 (int-auto-1).');
      expect(okFetch).toHaveBeenCalledTimes(1);
      const sentBody = JSON.parse(String((okFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
      expect(sentBody.params.arguments.input.turns).toEqual([
        { role: 'interviewer', speaker: 'Speaker 1', text: 'How do you prepare for night shifts?', offsetMs: null },
        { role: 'participant', speaker: 'Alice', text: 'I review the ward board first.', offsetMs: null },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('batch inputs, directory scanning, --out-dir disambiguation, and batch --dry-run', () => {
  it('flat-scans directories lexicographically, ignores dotfiles/unsupported files, and rejects empty directories', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-dir-'));
    const emptyDir = path.join(dir, 'empty');
    const nestedDir = path.join(dir, 'nested');
    try {
      await mkdir(emptyDir, { recursive: true });
      await mkdir(nestedDir, { recursive: true });
      await writeFile(path.join(dir, '.hidden.vtt'), 'WEBVTT\n', 'utf8');
      await writeFile(path.join(dir, 'readme.pdf'), 'not supported', 'utf8');
      await writeFile(path.join(nestedDir, 'ignored.md'), 'Interviewer: hi\n', 'utf8');
      await writeFile(path.join(dir, '02-notes.md'), 'Interviewer: Q\nParticipant: A\n', 'utf8');
      await writeFile(path.join(dir, '01-audio.m4a'), Buffer.from('fake-m4a'));
      await writeFile(path.join(dir, '03-call.vtt'), 'WEBVTT\n', 'utf8');

      const resolved = await resolveInputFiles([dir]);
      expect(resolved).toEqual([
        { kind: 'audio', path: path.join(dir, '01-audio.m4a'), mimeType: 'audio/mp4' },
        { kind: 'transcript', path: path.join(dir, '02-notes.md') },
        { kind: 'transcript', path: path.join(dir, '03-call.vtt') },
      ]);

      await writeFile(path.join(emptyDir, 'notes.pdf'), 'pdf', 'utf8');
      await expect(resolveInputFiles([emptyDir])).rejects.toThrow(/contains no supported/);
      await expect(resolveInputFiles([path.join(dir, 'readme.pdf')])).rejects.toThrow(/Unsupported file/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('disambiguates duplicate stems in --out-dir, rejects --out on >1 directory files, and prints aggregate batch --dry-run', async () => {
    expect(
      assignOutDirPaths(['/a/interview.m4a', '/b/interview.vtt', '/c/INTERVIEW.md', '/d/other.txt'], '/out'),
    ).toEqual([
      '/out/interview.diarized.json',
      '/out/interview-2.diarized.json',
      '/out/INTERVIEW-3.diarized.json',
      '/out/other.diarized.json',
    ]);

    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-outdir-'));
    const subA = path.join(dir, 'a');
    const subB = path.join(dir, 'b');
    const outDir = path.join(dir, 'out');
    try {
      await mkdir(subA, { recursive: true });
      await mkdir(subB, { recursive: true });
      await writeFile(
        path.join(subA, 'session.md'),
        'Interviewer: Welcome.\nParticipant: Glad to be here.\n',
        'utf8',
      );
      await writeFile(
        path.join(subB, 'session.txt'),
        'Speaker 1: What happened next?\nSpeaker 2: We rolled back the change.\n',
        'utf8',
      );
      await writeFile(
        path.join(subA, 'second.txt'),
        '访谈者：你好。\n受访者：你好。\n',
        'utf8',
      );

      // --out fails when directory expands to >1 files.
      await expect(
        runCli([subA, '--out', path.join(dir, 'one.json')]),
      ).rejects.toThrow(/Use --out-dir/);

      let stdoutText = '';
      let stderrText = '';
      const res = await runCli(
        [path.join(subA, 'session.md'), path.join(subB, 'session.txt'), '--out-dir', outDir, '--dry-run'],
        {
          stdout: { write: (chunk: string) => { stdoutText += chunk; } },
          stderr: { write: (chunk: string) => { stderrText += chunk; } },
        },
      );

      expect(res.exitCode).toBe(0);
      expect(stderrText).toContain('session.diarized.json');
      expect(stderrText).toContain('session-2.diarized.json');

      const firstWritten = JSON.parse(await readFile(path.join(outDir, 'session.diarized.json'), 'utf8'));
      const secondWritten = JSON.parse(await readFile(path.join(outDir, 'session-2.diarized.json'), 'utf8'));
      expect(firstWritten.turns).toHaveLength(2);
      expect(secondWritten.turns).toHaveLength(2);

      // Batch dry-run prints per-file summaries + aggregate speaker table + suggested --map.
      expect(stdoutText).toContain('Dry-run batch summary (2 files)');
      expect(stdoutText).toContain('[1/2]');
      expect(stdoutText).toContain('[2/2]');
      expect(stdoutText).toContain('Batch speaker summary (4 distinct speakers across 2 files)');
      expect(stdoutText).toContain('Interviewer (1 turn, 1 file -> interviewer (auto))');
      expect(stdoutText).toContain('Suggested batch mapping flag: --map "Speaker 1=interviewer,Speaker 2=participant"');

      const batchSummaryAllResolved = formatBatchDryRunSummary([
        {
          inputPath: 'a.md',
          sourceLabel: 'a.md',
          segments: [
            { speaker: 'Interviewer', text: 'Q', offsetMs: null },
            { speaker: 'Participant', text: 'A', offsetMs: null },
          ],
        },
        {
          inputPath: 'b.txt',
          sourceLabel: 'b.txt',
          segments: [
            { speaker: '访谈者', text: '问', offsetMs: null },
            { speaker: '受访者', text: '答', offsetMs: null },
          ],
        },
      ]);
      expect(batchSummaryAllResolved).toContain('All batch speakers resolved.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('/mcp importInterviews batching, chunking, replay idempotency, and --request-reading', () => {
  it('builds importInterviews wire payloads, chunks under byte & item caps, and rejects oversized single transcripts', () => {
    const req = buildMcpBatchImportRequest({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-batch',
      language: 'en',
      items: [
        {
          idempotencyKey: 'a'.repeat(64),
          language: 'en',
          turns: [{ role: 'participant', speaker: 'P1', text: 'First', offsetMs: 0 }],
          conductedAt: Date.UTC(2026, 11, 18, 12, 0, 0, 0),
          sourceLabel: 'p01.md',
        },
      ],
    });
    expect(req.payload).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'call_operation',
        arguments: {
          operation: 'importInterviews',
          input: {
            studyId: 'study-batch',
            language: 'en',
            items: [
              {
                idempotencyKey: 'a'.repeat(64),
                language: 'en',
                turns: [{ role: 'participant', speaker: 'P1', text: 'First', offsetMs: 0 }],
                conductedAt: Date.UTC(2026, 11, 18, 12, 0, 0, 0),
                sourceLabel: 'p01.md',
              },
            ],
          },
        },
      },
    });

    // Item-count chunking: 55 small items -> 50 + 5.
    const fiftyFive = Array.from({ length: 55 }, (_, i) => ({
      idempotencyKey: String(i).padStart(64, '0'),
      turns: [{ role: 'participant' as const, speaker: 'P', text: `Answer ${i}`, offsetMs: null }],
      sourceLabel: `file-${i}.md`,
    }));
    const itemChunks = chunkBatchImportItems({ studyId: 'study-batch', language: 'en', items: fiftyFive });
    expect(itemChunks.map((c) => c.length)).toEqual([MAX_BATCH_IMPORT_ITEMS, 5]);

    // Byte-cap chunking: 3 items of ~700 KiB each -> chunk 1 (2 items ~1.4 MiB), chunk 2 (1 item ~700 KiB).
    const largeTurns = Array.from({ length: 37 }, () => ({
      role: 'participant' as const,
      speaker: 'P1',
      text: 'z'.repeat(19_000),
      offsetMs: null,
    }));
    const largeItems = [0, 1, 2].map((i) => ({
      idempotencyKey: String(i).padStart(64, 'b'),
      turns: largeTurns,
      sourceLabel: `large-${i}.json`,
    }));
    const byteChunks = chunkBatchImportItems({ studyId: 'study-batch', language: 'en', items: largeItems });
    expect(byteChunks.map((c) => c.length)).toEqual([2, 1]);
    for (const chunk of byteChunks) {
      const built = buildMcpBatchImportRequest({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-batch',
        language: 'en',
        items: chunk,
      });
      expect(Buffer.byteLength(built.init.body, 'utf8')).toBeLessThanOrEqual(MCP_MAX_BODY_BYTES);
    }

    // Single transcript exceeding 2 MiB fails with clear --out / --out-dir fallback message.
    const oversizedSingle = {
      idempotencyKey: 'f'.repeat(64),
      turns: Array.from({ length: 115 }, () => ({
        role: 'participant' as const,
        speaker: 'P1',
        text: 'x'.repeat(19_000),
        offsetMs: null,
      })),
      sourceLabel: 'huge.json',
    };
    expect(() =>
      chunkBatchImportItems({ studyId: 'study-batch', language: 'en', items: [oversizedSingle] }),
    ).toThrow(/huge\.json[\s\S]*2 MiB[\s\S]*--out-dir/);
  });

  it('pushes multi-chunk importInterviews batches, merges global indices, and reports invalid-items clearly', async () => {
    const items = [0, 1, 2].map((i) => ({
      idempotencyKey: String(i).padStart(64, 'c'),
      turns: [{ role: 'participant' as const, speaker: 'P', text: `Transcript ${i}`, offsetMs: null }],
      sourceLabel: `p0${i + 1}.md`,
    }));

    const sentChunks: number[] = [];
    let callIdx = 0;
    const reply = await pushBatchImportViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-1',
      language: 'en',
      items,
      maxItems: 2,
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body));
        expect(parsed.params.arguments.operation).toBe('importInterviews');
        const chunkItems = parsed.params.arguments.input.items as Array<{ idempotencyKey: string }>;
        sentChunks.push(chunkItems.length);
        const batchNum = callIdx;
        callIdx += 1;
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () => ({
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    status: 'completed',
                    importedCount: chunkItems.length,
                    replayedCount: batchNum === 0 ? 1 : 0,
                    failedCount: 0,
                    results: chunkItems.map((it, localIdx) => ({
                      index: localIdx,
                      idempotencyKey: it.idempotencyKey,
                      status: 'imported',
                      interview: { id: `int-${batchNum}-${localIdx}`, number: batchNum * 2 + localIdx + 1 },
                      replayed: batchNum === 0 && localIdx === 0,
                    })),
                  }),
                },
              ],
            },
          }),
        };
      },
    });

    expect(sentChunks).toEqual([2, 1]);
    expect(reply).toMatchObject({
      status: 'completed',
      chunks: 2,
      importedCount: 3,
      replayedCount: 1,
      failedCount: 0,
    });
    expect(reply.results.map((r: { index: number }) => r.index)).toEqual([0, 1, 2]);

    // Surfaces invalid-items errors cleanly.
    await expect(
      pushBatchImportViaMcp({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-1',
        language: 'en',
        items: items.slice(0, 1),
        fetchImpl: async () => ({
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () => ({
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    status: 'invalid-items',
                    errors: [
                      {
                        index: 0,
                        idempotencyKey: items[0].idempotencyKey,
                        sourceLabel: 'p01.md',
                        reason: 'unmapped-speaker',
                        error: 'Speaker not mapped',
                        unmappedSpeakers: ['Alice'],
                      },
                    ],
                  }),
                },
              ],
            },
          }),
        }),
      }),
    ).rejects.toThrow(/p01\.md.*unmapped-speaker.*Alice/);
  });

  it('batches --request-reading in groups of 16 JSON-RPC messages and handles state-changed & limited cleanly', async () => {
    expect(MCP_MAX_JSONRPC_BATCH).toBe(16);

    const nineteenIds = Array.from({ length: 19 }, (_, i) => `interview-${i + 1}`);
    const singleReq = buildMcpReadingBatchRequest({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-read',
      interviewIds: ['interview-1'],
    });
    expect(singleReq.payload).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'call_operation',
          arguments: {
            operation: 'requestReading',
            input: {
              interviewId: 'interview-1',
              expectedGeneration: 0,
              idempotencyKey: computeReadingIdempotencyKey('study-read', 'interview-1'),
            },
          },
        },
      },
    ]);

    // 19 interviews -> 2 JSON-RPC batch POSTs (16 + 3), mixing accepted, existing, and state-changed.
    const batchSizes: number[] = [];
    const okSummary = await requestReadingsViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-read',
      interviewIds: nineteenIds,
      fetchImpl: async (_url, init) => {
        const reqs = JSON.parse(String(init?.body)) as Array<{ id: number; params: { arguments: { input: { interviewId: string } } } }>;
        batchSizes.push(reqs.length);
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () =>
            reqs.map((r) => {
              const iid = r.params.arguments.input.interviewId;
              const body =
                iid === 'interview-2'
                  ? { status: 'existing', runId: 'run-2', generation: 1 }
                  : iid === 'interview-18'
                    ? { status: 'state-changed' }
                    : { status: 'accepted', runId: `run-${iid}`, generation: 1 };
              return {
                jsonrpc: '2.0',
                id: r.id,
                result: { content: [{ type: 'text', text: JSON.stringify(body) }] },
              };
            }),
        };
      },
    });

    expect(batchSizes).toEqual([16, 3]);
    expect(okSummary).toMatchObject({
      requestedTotal: 19,
      batchesSent: 2,
      queuedCount: 17,
      existingCount: 1,
      alreadyHasReadingCount: 1,
      limitedCount: 0,
      failedCount: 0,
    });

    // When rate-limited in batch 1, stops before sending batch 2 and records retryAfterSeconds without throwing.
    const limitedBatchSizes: number[] = [];
    const limitedSummary = await requestReadingsViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-read',
      interviewIds: nineteenIds,
      fetchImpl: async (_url, init) => {
        const reqs = JSON.parse(String(init?.body)) as Array<{ id: number }>;
        limitedBatchSizes.push(reqs.length);
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () =>
            reqs.map((r, idx) => ({
              jsonrpc: '2.0',
              id: r.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify(
                      idx < 14
                        ? { status: 'accepted', runId: `run-${r.id}`, generation: 1 }
                        : { status: 'limited', retryAfterSeconds: 45 },
                    ),
                  },
                ],
              },
            })),
        };
      },
    });

    expect(limitedBatchSizes).toEqual([16]);
    expect(limitedSummary).toMatchObject({
      requestedTotal: 19,
      batchesSent: 1,
      queuedCount: 14,
      limitedCount: 5,
      retryAfterSeconds: 45,
      failedCount: 0,
    });
  });

  it('runs end-to-end directory batch --import --request-reading with deterministic replay idempotency', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-batch-e2e-'));
    try {
      await writeFile(
        path.join(dir, '01-en.md'),
        'Interviewer: How did onboarding go?\nParticipant: Very smooth with the checklist.\n',
        'utf8',
      );
      await writeFile(
        path.join(dir, '02-zh.txt'),
        '访谈者：工具好用吗？\n受访者：导出很方便。\n',
        'utf8',
      );

      const postedBodies: unknown[] = [];
      const seenKeys = new Map<string, { id: string; number: number }>();
      let nextNum = 10;

      const fakeFetch = async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        postedBodies.push(body);

        if (Array.isArray(body)) {
          // JSON-RPC batch of requestReading calls
          return {
            status: 200,
            ok: true,
            headers: new Headers(),
            json: async () =>
              body.map((msg: { id: number; params: { arguments: { input: { interviewId: string } } } }, idx: number) => ({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify(
                        idx === 0
                          ? { status: 'accepted', runId: 'run-a', generation: 1 }
                          : { status: 'state-changed' },
                      ),
                    },
                  ],
                },
              })),
          };
        }

        // importInterviews call
        const items = body.params.arguments.input.items as Array<{ idempotencyKey: string }>;
        let replayedCount = 0;
        const results = items.map((item, idx) => {
          const existing = seenKeys.get(item.idempotencyKey);
          if (existing) {
            replayedCount += 1;
            return {
              index: idx,
              idempotencyKey: item.idempotencyKey,
              status: 'imported',
              interview: existing,
              replayed: true,
            };
          }
          const created = { id: `int-${nextNum}`, number: nextNum };
          nextNum += 1;
          seenKeys.set(item.idempotencyKey, created);
          return {
            index: idx,
            idempotencyKey: item.idempotencyKey,
            status: 'imported',
            interview: created,
            replayed: false,
          };
        });

        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          json: async () => ({
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    status: 'completed',
                    importedCount: items.length,
                    replayedCount,
                    failedCount: 0,
                    results,
                  }),
                },
              ],
            },
          }),
        };
      };

      let stdout1 = '';
      const run1 = await runCli(
        [
          dir,
          '--import',
          '--request-reading',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-field',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { stdout1 += chunk; } },
          fetchImpl: fakeFetch,
        },
      );

      expect(run1.exitCode).toBe(0);
      expect(stdout1).toContain('Imported 2/2 interviews.');
      expect(stdout1).toContain('Readings: queued 1 reading, 1 already had a reading.');
      expect(postedBodies).toHaveLength(2);

      // Re-run with an extra unused --map speaker: per-file resolvedMapping stays identical -> both replay!
      let stdout2 = '';
      const run2 = await runCli(
        [
          dir,
          '--import',
          '--map',
          'ExtraSpeaker=participant',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-field',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { stdout2 += chunk; } },
          fetchImpl: fakeFetch,
        },
      );

      expect(run2.exitCode).toBe(0);
      expect(stdout2).toContain('Imported 2/2 interviews, 2 replayed.');
      expect('batchReply' in run1 && 'batchReply' in run2).toBe(true);
      if ('batchReply' in run1 && 'batchReply' in run2) {
        expect(run2.batchReply.results.map((r: { idempotencyKey: string }) => r.idempotencyKey)).toEqual(
          run1.batchReply.results.map((r: { idempotencyKey: string }) => r.idempotencyKey),
        );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('review gauntlet regressions (#2, #4, #5, #6, #10, #11, #14, #15)', () => {
  it('#2: --out-dir never overwrites an existing input file or pre-existing file in the output directory', async () => {
    expect(
      assignOutDirPaths(['/data/a.txt', '/data/a.diarized.json'], '/data'),
    ).toEqual([
      '/data/a-2.diarized.json',
      '/data/a.diarized.diarized.json',
    ]);

    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-no-overwrite-'));
    try {
      const txtPath = path.join(dir, 'a.txt');
      const existingDiarizedPath = path.join(dir, 'a.diarized.json');
      const originalExistingContent = JSON.stringify({
        sourceLabel: 'ORIGINAL INPUT FILE',
        turns: [{ speaker: 'Participant', timestamp: '0:00', offsetMs: 0, text: 'Do not overwrite me.' }],
      });
      await writeFile(txtPath, 'Interviewer: Question\nParticipant: Answer\n', 'utf8');
      await writeFile(existingDiarizedPath, originalExistingContent, 'utf8');

      // Writing --out-dir directly into the same input directory must leave a.diarized.json untouched.
      const res = await runCli([dir, '--out-dir', dir], {
        stderr: { write: () => {} },
      });
      expect(res.exitCode).toBe(0);
      expect(await readFile(existingDiarizedPath, 'utf8')).toBe(originalExistingContent);

      const disambiguated = JSON.parse(await readFile(path.join(dir, 'a-2.diarized.json'), 'utf8'));
      expect(disambiguated.turns).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('#4: pushBatchImportViaMcp halts remaining chunks on batch-stopping store errors and runCli returns exitCode 1', async () => {
    const items = [0, 1, 2, 3].map((i) => ({
      idempotencyKey: String(i).padStart(64, 'd'),
      turns: [{ role: 'participant' as const, speaker: 'P', text: `Item ${i}`, offsetMs: null }],
      sourceLabel: `p0${i + 1}.md`,
    }));

    const fetchSpy = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: new Headers(),
      json: async () => ({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                status: 'completed',
                importedCount: 1,
                replayedCount: 0,
                failedCount: 1,
                results: [
                  { index: 0, idempotencyKey: items[0].idempotencyKey, status: 'imported', interview: { id: 'i-1', number: 1 }, replayed: false },
                  { index: 1, idempotencyKey: items[1].idempotencyKey, status: 'unavailable' },
                ],
              }),
            },
          ],
        },
      }),
    }));

    const haltedReply = await pushBatchImportViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-1',
      language: 'en',
      items,
      maxItems: 2,
      fetchImpl: fetchSpy,
    });

    // Stopped after chunk 1 instead of hammering chunk 2.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(haltedReply).toMatchObject({
      status: 'completed',
      chunks: 1,
      totalChunks: 2,
      halted: true,
      importedCount: 1,
      failedCount: 3,
    });
    expect(haltedReply.results.map((r: { status: string }) => r.status)).toEqual([
      'imported',
      'unavailable',
      'skipped',
      'skipped',
    ]);

    // End-to-end runCli returns exitCode 1 and logs failures to stderr when batch fails or reading errors.
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-exit1-'));
    try {
      await writeFile(path.join(dir, '01.md'), 'Interviewer: Q1\nParticipant: A1\n', 'utf8');
      await writeFile(path.join(dir, '02.md'), 'Interviewer: Q2\nParticipant: A2\n', 'utf8');

      let stderrText = '';
      const res = await runCli(
        [
          dir,
          '--import',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-1',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: () => {} },
          stderr: { write: (chunk: string) => { stderrText += chunk; } },
          fetchImpl: async () => ({
            status: 200,
            ok: true,
            headers: new Headers(),
            json: async () => ({
              jsonrpc: '2.0',
              id: 1,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      status: 'completed',
                      importedCount: 1,
                      replayedCount: 0,
                      failedCount: 1,
                      results: [
                        { index: 0, idempotencyKey: 'k0', status: 'imported', interview: { id: 'i-1', number: 1 }, replayed: false },
                        { index: 1, idempotencyKey: 'k1', status: 'key-reused' },
                      ],
                    }),
                  },
                ],
              },
            }),
          }),
        },
      );

      expect(res.exitCode).toBe(1);
      expect(stderrText).toContain('Failed (key-reused)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('#5: requestReadingsViaMcp matches JSON-RPC responses strictly by id and marks missing/duplicate ids as error', async () => {
    const missingIdSummary = await requestReadingsViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-1',
      interviewIds: ['int-1', 'int-2'],
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => [
          // Only id: 2 is returned; id: 1 is missing and must NOT borrow envelopes[0]!
          {
            jsonrpc: '2.0',
            id: 2,
            result: { content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', runId: 'r-2', generation: 1 }) }] },
          },
        ],
      }),
    });

    expect(missingIdSummary).toMatchObject({
      queuedCount: 1,
      failedCount: 1,
    });
    expect(missingIdSummary.results[0]).toMatchObject({
      interviewId: 'int-1',
      status: 'error',
    });
    expect(missingIdSummary.results[1]).toMatchObject({
      interviewId: 'int-2',
      status: 'accepted',
      runId: 'r-2',
    });

    const duplicateIdSummary = await requestReadingsViaMcp({
      installationUrl: 'https://interviews.example.org',
      accessToken: PERSONAL_JWT,
      studyId: 'study-1',
      interviewIds: ['int-1'],
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => [
          { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', runId: 'r-a', generation: 1 }) }] } },
          { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', runId: 'r-b', generation: 1 }) }] } },
        ],
      }),
    });

    expect(duplicateIdSummary).toMatchObject({ queuedCount: 0, failedCount: 1 });
    expect(duplicateIdSummary.results[0]).toMatchObject({
      interviewId: 'int-1',
      status: 'error',
    });
  });

  it('#6: batch dry-run resolves speaker roles per file and warns instead of printing a conflicting --map guess', () => {
    const flippedEntries = [
      {
        inputPath: '01.md',
        sourceLabel: '01.md',
        segments: [
          { speaker: 'Alex', text: 'First question?', offsetMs: null },
          { speaker: 'Sam', text: 'First answer.', offsetMs: null },
        ],
      },
      {
        inputPath: '02.md',
        sourceLabel: '02.md',
        segments: [
          { speaker: 'Sam', text: 'Second question?', offsetMs: null },
          { speaker: 'Alex', text: 'Second answer.', offsetMs: null },
        ],
      },
    ];

    const autoMapPreview = formatBatchDryRunSummary(flippedEntries, { autoMap: true });
    expect(autoMapPreview).toContain('Alex (2 turns, 2 files -> varies by file: interviewer (auto-map) / participant (auto-map))');
    expect(autoMapPreview).toContain('Sam (2 turns, 2 files -> varies by file: participant (auto-map) / interviewer (auto-map))');

    const unmappedPreview = formatBatchDryRunSummary(flippedEntries, { autoMap: false });
    expect(unmappedPreview).toContain('Speaker order varies across files');
    expect(unmappedPreview).not.toContain('Suggested batch mapping flag:');
  });

  it('#10: computeImportIdempotencyKey incorporates conductedAt/sourceLabel and audio chunk errors point to --out-dir', async () => {
    const sha = 'e'.repeat(64);
    const baseKey = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { A: 'participant' },
      language: 'en',
    });
    const withDate = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { A: 'participant' },
      language: 'en',
      conductedAt: Date.UTC(2026, 11, 18, 12, 0, 0, 0),
    });
    const withSource = computeImportIdempotencyKey({
      audioSha256: sha,
      speakerMapping: { A: 'participant' },
      language: 'en',
      sourceLabel: 'Site A',
    });
    expect(baseKey).not.toBe(withDate);
    expect(baseKey).not.toBe(withSource);
    expect(withDate).not.toBe(withSource);

    // Mid-batch failure on audio run advises --out-dir instead of claiming re-running audio replays safely.
    const items = [0, 1].map((i) => ({
      idempotencyKey: String(i).padStart(64, 'a'),
      turns: [{ role: 'participant' as const, speaker: 'P', text: `Audio ${i}`, offsetMs: null }],
      sourceLabel: `clip-${i}.m4a`,
    }));
    let call = 0;
    await expect(
      pushBatchImportViaMcp({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-1',
        language: 'en',
        items,
        maxItems: 1,
        hasAudio: true,
        fetchImpl: async () => {
          call += 1;
          if (call === 1) {
            return {
              status: 200,
              ok: true,
              headers: new Headers(),
              json: async () => ({
                jsonrpc: '2.0',
                id: 1,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 'completed',
                        importedCount: 1,
                        replayedCount: 0,
                        failedCount: 0,
                        results: [{ index: 0, idempotencyKey: items[0].idempotencyKey, status: 'imported', interview: { id: 'i-1', number: 1 }, replayed: false }],
                      }),
                    },
                  ],
                },
              }),
            };
          }
          return { status: 503, ok: false, headers: new Headers() };
        },
      }),
    ).rejects.toThrow(/--out-dir.*paid transcription/);
  });

  it('#11: rejects malformed UTF-8 transcript files instead of inserting U+FFFD replacement characters', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-utf8-'));
    try {
      const badPath = path.join(dir, 'corrupt.txt');
      // Invalid UTF-8 byte sequence (0xff, 0xfe).
      await writeFile(badPath, Buffer.from([0x49, 0x6e, 0x74, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));

      await expect(runCli([badPath, '--dry-run'])).rejects.toThrow(/not valid UTF-8/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('#14 & #15: truncates source labels without splitting UTF-16 surrogate pairs and gives accurate >2 MiB guidance', () => {
    // 499 'a' chars + 2-code-unit emoji '😀' (501 code units total): must step back to 499 rather than leaving lone 0xD83D.
    const emojiEdge = `${'a'.repeat(499)}😀`;
    const label = buildSourceLabel({ customSource: emojiEdge, inputPath: 'clip.m4a', transcription: null });
    expect(label).toBe('a'.repeat(499));
    expect(label?.length).toBe(499);
    for (let i = 0; i < (label?.length ?? 0); i += 1) {
      const code = label!.charCodeAt(i);
      expect(code >= 0xd800 && code <= 0xdfff).toBe(false);
    }

    // >2 MiB error does not falsely claim browser upload bypasses the 2 MiB limit.
    const oversizedTurns = Array.from({ length: 115 }, () => ({
      role: 'participant' as const,
      speaker: 'P1',
      text: 'x'.repeat(19_000),
      offsetMs: null,
    }));
    let errMsg = '';
    try {
      buildMcpImportRequest({
        installationUrl: 'https://interviews.example.org',
        accessToken: PERSONAL_JWT,
        studyId: 'study-1',
        idempotencyKey: 'd'.repeat(64),
        language: 'en',
        turns: oversizedTurns,
      });
    } catch (error) {
      errMsg = error instanceof Error ? error.message : String(error);
    }
    expect(errMsg).toContain('2 MiB');
    expect(errMsg).toContain('Split');
    expect(errMsg).not.toContain('Import transcript" form');
  });
});

async function buildSyntheticDocx(bodyXml: string): Promise<Uint8Array> {
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${bodyXml}</w:body></w:document>`;
  const zip = createZipStream();
  const chunks: Uint8Array[] = [];
  const reading = (async () => {
    const reader = zip.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  })();
  await zip.addFile(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  await zip.addFile('word/document.xml', xml);
  await zip.finish();
  await reading;
  return Buffer.concat(chunks);
}

function wordParagraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function wordTable(rows: string[][]): string {
  return (
    '<w:tbl>' +
    rows
      .map(
        (cells) =>
          '<w:tr>' +
          cells.map((cell) => `<w:tc>${wordParagraph(cell)}</w:tc>`).join('') +
          '</w:tr>',
      )
      .join('') +
    '</w:tbl>'
  );
}

describe('scripts/transcribe-import.mjs .docx support', () => {
  it('recognizes .docx in USAGE, parseCliArgs, positional inputs, --input-transcript, and directory flat-scans', async () => {
    expect(CLI_TRANSCRIPT_FILE_EXTENSIONS).toContain('.docx');
    expect(USAGE).toContain('.docx');

    const singleParsed = parseCliArgs(['field-interview.docx', '--dry-run'], {});
    expect(singleParsed).toMatchObject({
      help: false,
      audioPath: null,
      inputTranscriptPath: 'field-interview.docx',
      provider: null,
      model: null,
      dryRun: true,
    });

    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-docx-scan-'));
    try {
      const docxA = path.join(dir, '01-ward.docx');
      const vttB = path.join(dir, '02-clinic.vtt');
      const mdC = path.join(dir, '03-home.md');
      const audioD = path.join(dir, '04-audio.m4a');
      const ignoredPdf = path.join(dir, 'notes.pdf');
      const nestedDir = path.join(dir, 'nested');
      await mkdir(nestedDir, { recursive: true });
      const explicitDocx = path.join(nestedDir, 'extra-session.docx');

      await writeFile(docxA, await buildSyntheticDocx(wordParagraph('Interviewer: Hello')));
      await writeFile(vttB, 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Participant>Hi</v>\n', 'utf8');
      await writeFile(mdC, 'Interviewer: Hi\nParticipant: Hello\n', 'utf8');
      await writeFile(audioD, Buffer.from('synthetic-audio'));
      await writeFile(ignoredPdf, Buffer.from('%PDF-1.4'));
      await writeFile(explicitDocx, await buildSyntheticDocx(wordParagraph('Participant: Extra')));

      const scanned = await resolveInputFiles([dir]);
      expect(scanned).toEqual([
        { kind: 'transcript', path: docxA },
        { kind: 'transcript', path: vttB },
        { kind: 'transcript', path: mdC },
        { kind: 'audio', path: audioD, mimeType: 'audio/mp4' },
      ]);

      const positionalAndExplicit = await resolveInputFiles([
        docxA,
        { path: explicitDocx, explicitTranscript: true },
      ]);
      expect(positionalAndExplicit).toEqual([
        { kind: 'transcript', path: docxA },
        { kind: 'transcript', path: explicitDocx },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('processes a timed 3-column Word speaker table through --dry-run, --out-dir, and --import preserving offsetMs', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-docx-table-'));
    try {
      const docxPath = path.join(dir, 'p01-clinic.docx');
      const outDir = path.join(dir, 'diarized-out');
      const tableDocx = await buildSyntheticDocx(
        wordTable([
          ['Time', 'Speaker', 'Transcript'],
          ['00:00', 'Interviewer', 'Walk me through your morning handoff.'],
          ['00:18', 'Participant', 'We review the night log together at the desk.'],
          ['01:05', 'Interviewer', 'What usually slows it down?'],
          ['01:14', 'Participant', 'Missing discharge notes from the evening shift.'],
        ]),
      );
      await writeFile(docxPath, tableDocx);

      // Direct byte parser round-trip (both named .docx and ZIP-magic extensionless).
      const direct = await parseTranscriptFileBytes(tableDocx, docxPath);
      expect(direct.speakers).toEqual(['Interviewer', 'Participant']);
      expect(direct.segments).toEqual([
        {
          speaker: 'Interviewer',
          text: 'Walk me through your morning handoff.',
          timestamp: '00:00',
          offsetMs: 0,
        },
        {
          speaker: 'Participant',
          text: 'We review the night log together at the desk.',
          timestamp: '00:18',
          offsetMs: 18_000,
        },
        {
          speaker: 'Interviewer',
          text: 'What usually slows it down?',
          timestamp: '01:05',
          offsetMs: 65_000,
        },
        {
          speaker: 'Participant',
          text: 'Missing discharge notes from the evening shift.',
          timestamp: '01:14',
          offsetMs: 74_000,
        },
      ]);
      const byZipMagic = await parseTranscriptFileBytes(tableDocx, '');
      expect(byZipMagic.segments).toEqual(direct.segments);

      // --dry-run prints offsets and auto-resolved speakers without calling providers.
      let dryStdout = '';
      const dryRes = await runCli([docxPath, '--dry-run'], {
        stdout: { write: (chunk: string) => { dryStdout += chunk; } },
        stderr: { write: () => {} },
      });
      expect(dryRes.exitCode).toBe(0);
      expect(dryStdout).toContain('0:00 – 1:14 (4/4 timed)');
      expect(dryStdout).toContain('Interviewer (2 turns -> interviewer (auto))');
      expect(dryStdout).toContain('Participant (2 turns -> participant (auto))');

      // --out-dir + --import writes <stem>.diarized.json (stripping .docx) and pushes offsetMs via /mcp.
      const sentBodies: unknown[] = [];
      let importStdout = '';
      let importStderr = '';
      const importRes = await runCli(
        [
          docxPath,
          '--out-dir',
          outDir,
          '--import',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-clinic',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { importStdout += chunk; } },
          stderr: { write: (chunk: string) => { importStderr += chunk; } },
          fetchImpl: async (_url: string, init?: RequestInit) => {
            sentBodies.push(JSON.parse(String(init?.body ?? '{}')));
            return {
              status: 200,
              ok: true,
              headers: new Headers(),
              json: async () => ({
                jsonrpc: '2.0',
                id: 1,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 'imported',
                        interview: { id: 'int-docx-1', number: 12 },
                        replayed: false,
                      }),
                    },
                  ],
                },
              }),
            };
          },
        },
      );

      expect(importRes.exitCode).toBe(0);
      expect(importStdout).toContain('Imported Interview 12 (int-docx-1).');
      expect(importStderr).toContain('p01-clinic.diarized.json');

      const outJson = JSON.parse(await readFile(path.join(outDir, 'p01-clinic.diarized.json'), 'utf8'));
      expect(outJson.sourceLabel).toBe('p01-clinic.docx');
      expect(outJson.turns).toEqual([
        {
          speaker: 'Interviewer',
          timestamp: '00:00',
          offsetMs: 0,
          text: 'Walk me through your morning handoff.',
        },
        {
          speaker: 'Participant',
          timestamp: '00:18',
          offsetMs: 18_000,
          text: 'We review the night log together at the desk.',
        },
        {
          speaker: 'Interviewer',
          timestamp: '01:05',
          offsetMs: 65_000,
          text: 'What usually slows it down?',
        },
        {
          speaker: 'Participant',
          timestamp: '01:14',
          offsetMs: 74_000,
          text: 'Missing discharge notes from the evening shift.',
        },
      ]);

      expect(sentBodies).toHaveLength(1);
      const sentReq = sentBodies[0] as {
        params: {
          arguments: {
            operation: string;
            input: {
              turns: Array<{ role: string; speaker: string; text: string; offsetMs: number | null }>;
            };
          };
        };
      };
      expect(sentReq.params.arguments.operation).toBe('importInterview');
      expect(sentReq.params.arguments.input.turns).toEqual([
        {
          role: 'interviewer',
          speaker: 'Interviewer',
          text: 'Walk me through your morning handoff.',
          offsetMs: 0,
        },
        {
          role: 'participant',
          speaker: 'Participant',
          text: 'We review the night log together at the desk.',
          offsetMs: 18_000,
        },
        {
          role: 'interviewer',
          speaker: 'Interviewer',
          text: 'What usually slows it down?',
          offsetMs: 65_000,
        },
        {
          role: 'participant',
          speaker: 'Participant',
          text: 'Missing discharge notes from the evening shift.',
          offsetMs: 74_000,
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('batch-imports a mixed directory of .docx and .md files via importInterviews and --request-reading', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-docx-batch-'));
    try {
      const docxPath = path.join(dir, '01-table.docx');
      const mdPath = path.join(dir, '02-notes.md');
      const outDir = path.join(dir, 'out');

      await writeFile(
        docxPath,
        await buildSyntheticDocx(
          wordTable([
            ['Timestamp', 'Speaker', 'Dialogue'],
            ['00:05', 'Interviewer', 'How did onboarding feel?'],
            ['00:12', 'Participant', 'Fast once the checklist arrived.'],
          ]),
        ),
      );
      await writeFile(mdPath, 'Interviewer: Any snags?\nParticipant: Printer setup took ten minutes.\n', 'utf8');

      const requests: unknown[] = [];
      let stdoutText = '';
      const res = await runCli(
        [
          dir,
          '--out-dir',
          outDir,
          '--import',
          '--request-reading',
          '--url',
          'https://interviews.example.org',
          '--study',
          'study-batch',
          '--language',
          'en',
        ],
        {
          env: { OI_ACCESS_TOKEN: PERSONAL_JWT },
          stdout: { write: (chunk: string) => { stdoutText += chunk; } },
          stderr: { write: () => {} },
          fetchImpl: async (_url: string, init?: RequestInit) => {
            const parsedBody = JSON.parse(String(init?.body ?? '{}'));
            requests.push(parsedBody);
            if (Array.isArray(parsedBody)) {
              return {
                status: 200,
                ok: true,
                headers: new Headers(),
                json: async () =>
                  parsedBody.map((msg: { id: number }) => ({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                      content: [
                        {
                          type: 'text',
                          text: JSON.stringify({ status: 'accepted', runId: `run-${msg.id}`, generation: 1 }),
                        },
                      ],
                    },
                  })),
              };
            }
            return {
              status: 200,
              ok: true,
              headers: new Headers(),
              json: async () => ({
                jsonrpc: '2.0',
                id: 1,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 'completed',
                        importedCount: 2,
                        replayedCount: 0,
                        failedCount: 0,
                        results: [
                          { index: 0, idempotencyKey: 'k0', status: 'imported', interview: { id: 'i-docx', number: 1 }, replayed: false },
                          { index: 1, idempotencyKey: 'k1', status: 'imported', interview: { id: 'i-md', number: 2 }, replayed: false },
                        ],
                      }),
                    },
                  ],
                },
              }),
            };
          },
        },
      );

      expect(res.exitCode).toBe(0);
      expect(stdoutText).toContain('Imported 2/2 interviews.');
      expect(stdoutText).toContain('Readings: queued 2 readings.');

      const diarizedDocx = JSON.parse(await readFile(path.join(outDir, '01-table.diarized.json'), 'utf8'));
      expect(diarizedDocx.turns[0].offsetMs).toBe(5_000);
      expect(diarizedDocx.turns[1].offsetMs).toBe(12_000);

      const batchCall = requests[0] as {
        params: {
          arguments: {
            operation: string;
            input: { items: Array<{ sourceLabel: string; turns: Array<{ offsetMs: number | null }> }> };
          };
        };
      };
      expect(batchCall.params.arguments.operation).toBe('importInterviews');
      expect(batchCall.params.arguments.input.items).toHaveLength(2);
      expect(batchCall.params.arguments.input.items[0].sourceLabel).toBe('01-table.docx');
      expect(batchCall.params.arguments.input.items[0].turns.map((t) => t.offsetMs)).toEqual([5_000, 12_000]);
      expect(batchCall.params.arguments.input.items[1].sourceLabel).toBe('02-notes.md');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects legacy OLE2 .doc files with an actionable re-save message', async () => {
    const ole2Bytes = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    await expect(parseTranscriptFileBytes(ole2Bytes)).rejects.toThrow(
      /Legacy \.doc files are not supported\. Save the document as \.docx or \.txt in Word and try again\./,
    );

    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-legacy-doc-'));
    try {
      const legacyDoc = path.join(dir, 'old-interview.doc');
      const misnamedDocx = path.join(dir, 'renamed-legacy.docx');
      await writeFile(legacyDoc, ole2Bytes);
      await writeFile(misnamedDocx, ole2Bytes);

      await expect(runCli(['--input-transcript', legacyDoc, '--dry-run'])).rejects.toThrow(
        /Legacy \.doc files are not supported\. Save the document as \.docx or \.txt in Word and try again\./,
      );
      await expect(runCli([misnamedDocx, '--dry-run'])).rejects.toThrow(
        /Legacy \.doc files are not supported\. Save the document as \.docx or \.txt in Word and try again\./,
      );
      await expect(runCli([legacyDoc, '--dry-run'])).rejects.toThrow(
        /Legacy \.doc files are not supported\. Save the document as \.docx or \.txt in Word and try again\./,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects oversized .docx, ZIP-magic, and plain-text transcript files via stat before buffering or calling paid audio providers', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'oi-cli-size-guard-'));
    try {
      const oversizedDocx = path.join(dir, 'huge.docx');
      await writeFile(oversizedDocx, Buffer.alloc(0));
      await truncate(oversizedDocx, MAX_DOCX_BYTES + 1);

      const oversizedZipAsTxt = path.join(dir, 'disguised-docx.txt');
      await writeFile(oversizedZipAsTxt, Uint8Array.from([0x50, 0x4b, 0x03, 0x04]));
      await truncate(oversizedZipAsTxt, MAX_DOCX_BYTES + 1);

      const oversizedText = path.join(dir, 'huge.txt');
      await writeFile(oversizedText, 'Interviewer: hello\n', 'utf8');
      await truncate(oversizedText, MAX_TEXT_TRANSCRIPT_FILE_BYTES + 1);

      const audioClip = path.join(dir, 'clip.m4a');
      await writeFile(audioClip, Buffer.from('synthetic-audio'));

      await expect(assertTranscriptFileSize(oversizedDocx)).rejects.toThrow(
        /Word document exceeds the 4 MiB size limit\./,
      );
      await expect(assertTranscriptFileSize(oversizedZipAsTxt)).rejects.toThrow(
        /Word document exceeds the 4 MiB size limit\./,
      );
      await expect(assertTranscriptFileSize(oversizedText)).rejects.toThrow(
        /exceeding the 16 MiB local file size limit/,
      );

      // In a mixed batch, oversized .docx fails pre-flight before any paid audio transcription runs.
      const audioSpy = vi.fn();
      await expect(
        runCli([audioClip, oversizedDocx, '--dry-run'], {
          env: { GEMINI_API_KEY: 'g-key' },
          transcribeWithGemini: audioSpy,
          transcribeWithOpenAI: audioSpy,
        }),
      ).rejects.toThrow(/Word document exceeds the 4 MiB size limit\./);
      expect(audioSpy).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
