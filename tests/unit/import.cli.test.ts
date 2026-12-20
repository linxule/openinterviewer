import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseTranscriptSource } from '@/lib/import/parseTranscript';
import {
  assertOpenAIAudioSize,
  buildDiarizedOutput,
  buildGeminiDiarizationRequest,
  buildMcpImportRequest,
  buildOpenAIDiarizationRequest,
  buildSourceLabel,
  computeImportIdempotencyKey,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  formatDryRunSummary,
  mapAndMergeSegments,
  MCP_MAX_BODY_BYTES,
  OPENAI_MAX_AUDIO_BYTES,
  parseCliArgs,
  parseConductedAt,
  parsePreDiarizedTranscript,
  parseSpeakerMapSpec,
  pushImportViaMcp,
  resolveAccessToken,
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

  it('validates mutually exclusive inputs, audio extensions, --conducted-at, and --import prerequisites', () => {
    expect(() => parseCliArgs([], {})).toThrow(/Provide an audio file path or --input-transcript/);
    expect(() => parseCliArgs(['a.m4a', '--input-transcript', 'b.json'], {})).toThrow(/not both/);
    expect(() => parseCliArgs(['notes.txt'], {})).toThrow(/Unsupported audio extension/);

    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--import'], {}),
    ).toThrow(/--import requires --language/);
    expect(() =>
      parseCliArgs(['--input-transcript', 'a.json', '--import', '--language', 'en'], {}),
    ).toThrow(/--import requires --map/);
    expect(() =>
      parseCliArgs(
        ['--input-transcript', 'a.json', '--import', '--language', 'en', '--map', 'A=participant'],
        {},
      ),
    ).toThrow(/--import requires --url/);
    expect(() =>
      parseCliArgs(
        [
          '--input-transcript',
          'a.json',
          '--import',
          '--language',
          'en',
          '--map',
          'A=participant',
          '--url',
          'http://remote.example.com',
        ],
        {},
      ),
    ).toThrow(/https:\/\//);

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
