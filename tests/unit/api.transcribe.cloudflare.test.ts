// @vitest-environment node
//
// Voice transcription at the route boundary
// (AGENTS.md: "Voice transcription runs only for a study whose `voiceInput`
// is `installation`, after the same consent verification and participant
// admission as an interview turn (`transcribe` operation). It calls Workers
// AI once ... and never stores or logs the audio or text.").
//
// Same harness as api.participant.cloudflare.test.ts: real configuration,
// readiness gate, participant authentication, request context, rate-limit
// plans and Durable Object client; only the WorkspaceStore object behind
// WORKSPACE_STORE is a scripted fake that records every RPC, and the Worker's
// `AI` binding is a spy. The object's own transactions are exercised against
// real SQLite in tests/workers/.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredStudy, makeStudyConfig } from '../fixtures/models';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

const providerFactory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/providers')>(),
  getInterviewProvider: providerFactory,
}));

import { POST as transcribePOST } from '@/app/api/transcribe/route';
import {
  createParticipantSessionToken,
  getParticipantSessionCookieName,
  PARTICIPANT_SESSION_HEADER_NAME,
} from '@/lib/auth';
import { encodeWav } from '@/lib/voice/wavClip';
import { MAX_VOICE_BYTES, WORKERS_AI_TRANSCRIPTION_MODEL } from '@/lib/transcription/workersAi';
import {
  WORKER_INVOCATION_ACCESSOR,
  type WorkerInvocation,
} from '@/lib/runtime/workerInvocation';
import type { StoredStudy, StudyConfig } from '@/types';

const WORKSPACE_ID = 'ws_0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://openinterviewer.example.workers.dev';
const CLOUDFLARE_ENV: Record<string, string> = {
  AI_TRANSPORT: 'direct',
  AI_PROVIDER: 'gemini',
  APP_BASE_URL: ORIGIN,
  ADMIN_PASSWORD: 'synthetic-admin-password-1',
  SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  OPERATOR_TOKEN: 'synthetic-operator-token-0123456789abcdefg',
  GEMINI_API_KEY: 'synthetic-gemini-provider-key',
  WORKSPACE_ID,
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};

const STUDY_ID = 'study-cf-voice';
const REVISION = 4;
const CONSENT_EN = 'Synthetic English consent naming Cloudflare Workers AI.';
const CONSENT_JA = '合成の日本語の同意文。Cloudflare Workers AI。';
const LINK_CODE = `${'V'.repeat(21)}_${'k'.repeat(21)}`;
const HANDLE = '6a1d0b9e-2c4f-4e8a-8b7d-0f1e2d3c4b5a';
const ADDRESS = '203.0.113.9';
// What the fake Workers AI hears; it must reach the participant and nothing else.
const SPOKEN_TEXT = 'synthetic spoken answer about onboarding';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const LINK_ID = sha256(LINK_CODE);

type RpcCall = { method: string; input: unknown };
type Handler = (input: never) => unknown;

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, Handler> = {};
/** Every step that matters, in order: store RPCs by method, then `ai.run`. */
let events: string[] = [];

const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async (input?: unknown) => {
      rpcCalls.push({ method: property, input });
      events.push(property);
      const handler = handlers[property];
      if (!handler) throw new Error(`unscripted RPC ${property}`);
      return handler(input as never);
    };
  },
});
const workspaceNamespace = {
  idFromName: () => ({}),
  getByName(name: string) {
    if (name !== WORKSPACE_ID) throw new Error('unexpected workspace object');
    return workspaceStub;
  },
};
const analysisQueue = { send: async () => undefined, sendBatch: async () => undefined };

const aiRun = vi.fn();
const aiBinding = { run: aiRun };

function installRuntime(bindings: Record<string, unknown> = {
  WORKSPACE_STORE: workspaceNamespace,
  ANALYSIS_QUEUE: analysisQueue,
  AI: aiBinding,
}): void {
  const invocation: WorkerInvocation = {
    env: { ...CLOUDFLARE_ENV, ...bindings },
    identity: { kind: 'address', address: ADDRESS },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

function voiceConfig(overrides: Partial<StudyConfig> = {}): StudyConfig {
  return makeStudyConfig({
    id: STUDY_ID,
    name: 'Cloudflare voice study',
    aiProvider: 'gemini',
    aiModel: 'gemini-4-carbon',
    consentText: CONSENT_EN,
    interviewLanguages: ['en', 'ja'],
    consentTextTranslations: { ja: CONSENT_JA },
    voiceInput: 'installation',
    createdAt: 1_760_000_000_000,
    ...overrides,
  });
}

function storedStudy(config: StudyConfig = voiceConfig()): StoredStudy {
  return makeStoredStudy({ id: STUDY_ID, config, revision: REVISION });
}

const linkRecord = {
  id: LINK_ID,
  version: 1,
  studyId: STUDY_ID,
  studyRevision: REVISION,
  createdAt: 1_760_000_000_000,
  expiresAt: null,
  revokedAt: null,
};

/** What the real object answers for a consent recorded in `language`. */
function consentRecordedIn(consentText: string) {
  const recordedHash = sha256(consentText);
  return (input: { participantSessionId: string; studyId: string; studyRevision: number; consentHash: string }) => (
    input.participantSessionId === HANDLE && input.studyId === STUDY_ID
      && input.studyRevision === REVISION && input.consentHash === recordedHash
      ? {
          status: 'accepted',
          consent: {
            version: 1,
            participantSessionId: HANDLE,
            studyId: STUDY_ID,
            studyRevision: REVISION,
            consentHash: recordedHash,
            acceptedAt: 1_760_000_100_000,
          },
        }
      : { status: 'mismatch' }
  );
}

function defaultHandlers(): Record<string, Handler> {
  return {
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study: storedStudy() }),
    getParticipantLink: () => ({ status: 'found', link: linkRecord }),
    verifyConsent: consentRecordedIn(CONSENT_JA) as Handler,
    admitParticipantRequest: () => ({ status: 'admitted' }),
  };
}

function clip(): Uint8Array {
  return encodeWav(new Float32Array(16_000).map((_, index) => Math.sin(index / 10) * 0.2));
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

async function transcribeRequest(
  bytes: Uint8Array = clip(),
  query = `studyId=${STUDY_ID}&language=ja`,
  contentType = 'audio/wav',
): Promise<Request> {
  const token = await createParticipantSessionToken(
    { id: LINK_ID, studyId: STUDY_ID, studyRevision: REVISION, expiresAt: null },
    HANDLE,
  );
  return new Request(`${ORIGIN}/api/transcribe?${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      Cookie: `${getParticipantSessionCookieName(HANDLE)}=${token}`,
      [PARTICIPANT_SESSION_HEADER_NAME]: HANDLE,
    },
    body: bytes as BodyInit,
  });
}

function rpcMethods(): string[] {
  return rpcCalls.map(call => call.method);
}

function rpcInputs(method: string): Array<Record<string, unknown>> {
  return rpcCalls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>);
}

/** Every line any console method printed during the test. */
function loggedText(): string {
  const spies = [console.error, console.warn, console.log, console.info, console.debug];
  return spies.flatMap(spy => vi.mocked(spy).mock.calls.map(args => args.map(String).join(' '))).join('\n');
}

beforeEach(() => {
  for (const [name, value] of Object.entries(CLOUDFLARE_ENV)) vi.stubEnv(name, value);
  rpcCalls = [];
  events = [];
  handlers = defaultHandlers();
  cookieJar.clear();
  installRuntime();
  aiRun.mockReset();
  aiRun.mockImplementation(async () => {
    events.push('ai.run');
    return { text: `  ${SPOKEN_TEXT}  ` };
  });
  for (const method of ['error', 'warn', 'log', 'info', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
  expect(providerFactory).not.toHaveBeenCalled();
});

describe('voice transcription on Cloudflare: the happy path', () => {
  it('verifies consent in the named language, admits a `transcribe` turn, then calls Workers AI exactly once', async () => {
    const audio = clip();

    const response = await transcribePOST(await transcribeRequest(audio));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ text: SPOKEN_TEXT });

    // Order: the session's link check, the canonical study, consent, admission, then Workers AI.
    expect(events.indexOf('verifyConsent')).toBeGreaterThan(-1);
    expect(events.indexOf('verifyConsent')).toBeLessThan(events.indexOf('admitParticipantRequest'));
    expect(events.indexOf('admitParticipantRequest')).toBeLessThan(events.indexOf('ai.run'));
    expect(events.filter(event => event === 'ai.run')).toHaveLength(1);
    expect(events.at(-1)).toBe('ai.run');

    // Consent is checked against the hash of the chosen language's consent text.
    expect(rpcInputs('verifyConsent')).toEqual([
      expect.objectContaining({
        participantSessionId: HANDLE,
        studyId: STUDY_ID,
        studyRevision: REVISION,
        consentHash: sha256(CONSENT_JA),
      }),
    ]);
    const [admission, ...moreAdmissions] = rpcInputs('admitParticipantRequest');
    expect(moreAdmissions).toEqual([]);
    expect(admission.operation).toBe('transcribe');
    const counters = admission.counters as Array<{ key: string }>;
    expect(counters.length).toBeGreaterThan(0);
    for (const counter of counters) expect(counter.key).toMatch(/^[a-f0-9]{64}$/);

    // One Workers AI request through the binding, with the clip and the ISO language.
    expect(aiRun).toHaveBeenCalledTimes(1);
    const [model, input] = aiRun.mock.calls[0];
    expect(model).toBe(WORKERS_AI_TRANSCRIPTION_MODEL);
    expect(input).toMatchObject({ task: 'transcribe', language: 'ja', audio: base64(audio) });

    // Nothing written: only reads and the admission charge reached the object,
    // and none of them carried the audio or the transcript.
    expect(new Set(rpcMethods())).toEqual(new Set([
      'getParticipantLink', 'getStudy', 'verifyConsent', 'admitParticipantRequest',
    ]));
    const sentToStore = JSON.stringify(rpcCalls);
    expect(sentToStore).not.toContain(SPOKEN_TEXT);
    expect(sentToStore).not.toContain(base64(audio).slice(0, 64));
    expect(sentToStore).not.toContain(CONSENT_JA);
    // And nothing was logged with them.
    const logged = loggedText();
    expect(logged).not.toContain(SPOKEN_TEXT);
    expect(logged).not.toContain(base64(audio).slice(0, 64));
  });

  it('a Workers AI failure is a retryable 502 that logs only the outcome kind, never audio or text', async () => {
    const audio = clip();
    aiRun.mockImplementation(async () => {
      events.push('ai.run');
      throw new Error(`provider echoed ${SPOKEN_TEXT}`);
    });

    const response = await transcribePOST(await transcribeRequest(audio));

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ code: 'VOICE_FAILED', retryable: true });
    expect(aiRun).toHaveBeenCalledTimes(1);
    const logged = loggedText();
    expect(logged).toContain('provider-failure');
    expect(logged).not.toContain(SPOKEN_TEXT);
    expect(logged).not.toContain(base64(audio).slice(0, 64));
    expect(JSON.stringify(rpcCalls)).not.toContain(base64(audio).slice(0, 64));
  });
});

describe('voice transcription on Cloudflare: only for an installation-voice study', () => {
  it.each([
    ['absent', undefined],
    ['off', 'off'],
    ['browser', 'browser'],
    ['device', 'device'],
  ] as const)('voiceInput %s is refused before consent, admission or Workers AI', async (_label, voiceInput) => {
    handlers.getStudy = () => ({ status: 'found', study: storedStudy(voiceConfig({ voiceInput })) });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'VOICE_NOT_ENABLED' });
    expect(rpcMethods()).not.toContain('verifyConsent');
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(aiRun).not.toHaveBeenCalled();
  });
});

describe('voice transcription on Cloudflare: consent before admission and Workers AI', () => {
  it('missing consent is 428 before admission and Workers AI', async () => {
    handlers.verifyConsent = () => ({ status: 'missing' });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(428);
    await expect(response.json()).resolves.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(rpcMethods()).toContain('verifyConsent');
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('consent given in another language does not cover a clip in this one: 428 before admission and Workers AI', async () => {
    // The participant consented in English; the clip names Japanese.
    handlers.verifyConsent = consentRecordedIn(CONSENT_EN) as Handler;

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(428);
    expect(rpcInputs('verifyConsent')).toEqual([expect.objectContaining({ consentHash: sha256(CONSENT_JA) })]);
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('a language the study does not offer is refused before any consent RPC', async () => {
    const response = await transcribePOST(await transcribeRequest(clip(), `studyId=${STUDY_ID}&language=ko`));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'LANGUAGE_NOT_OFFERED' });
    expect(rpcMethods()).not.toContain('verifyConsent');
    expect(aiRun).not.toHaveBeenCalled();
  });
});

describe('voice transcription on Cloudflare: admission before Workers AI', () => {
  it('a limited admission is 429 with Retry-After and never reaches Workers AI', async () => {
    handlers.admitParticipantRequest = () => ({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 90 });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('90');
    expect(rpcInputs('admitParticipantRequest')).toEqual([expect.objectContaining({ operation: 'transcribe' })]);
    expect(aiRun).not.toHaveBeenCalled();
  });
});

describe('voice transcription on Cloudflare: a held or unavailable store fails closed', () => {
  it.each([
    ['maintenance', true, 'maintenance'],
    ['recovery-epoch-mismatch', false, 'workspace-unavailable'],
  ] as const)('a %s hold at the session link check is a 503 before consent and Workers AI', async (reason, retryable, publicReason) => {
    handlers.getParticipantLink = () => ({ status: 'held', reason });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable, reason: publicReason });
    expect(rpcMethods()).not.toContain('verifyConsent');
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('a hold that begins at admission is the held-workspace 503, never Workers AI', async () => {
    handlers.admitParticipantRequest = () => ({ status: 'held', reason: 'maintenance' });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true, reason: 'maintenance' });
    expect(aiRun).not.toHaveBeenCalled();
  });

  it.each([
    ['verifyConsent answers unavailable', () => { handlers.verifyConsent = () => ({ status: 'unavailable' }); }],
    ['verifyConsent throws', () => { delete handlers.verifyConsent; }],
    ['verifyConsent answers outside its closed union', () => { handlers.verifyConsent = () => ({ status: 'accepted-ish' }); }],
    ['admission answers unavailable', () => { handlers.admitParticipantRequest = () => ({ status: 'unavailable' }); }],
    ['admission throws', () => { delete handlers.admitParticipantRequest; }],
    ['admission answers outside its closed union', () => { handlers.admitParticipantRequest = () => ({ status: 'ok' }); }],
    ['the study read is unavailable', () => { handlers.getStudy = () => ({ status: 'unavailable' }); }],
  ])('%s: a retryable 503 and no Workers AI call', async (_label, arrange) => {
    arrange();

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(503);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('without the Workers AI binding the route says so after consent, before admission is charged', async () => {
    installRuntime({ WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue });

    const response = await transcribePOST(await transcribeRequest());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: 'VOICE_UNAVAILABLE', retryable: true });
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
  });
});

describe('voice transcription on Cloudflare: the clip is checked before any store or Workers AI call', () => {
  it.each([
    ['one byte over the 60-second ceiling', () => new Uint8Array(MAX_VOICE_BYTES + 1), 'audio/wav', 413],
    ['a 48 kHz WAV', () => encodeWav(new Float32Array(4_800), 48_000), 'audio/wav', 400],
    ['text dressed as a WAV header', () => new TextEncoder().encode('RIFF....WAVEnot audio at all, just text'), 'audio/wav', 400],
    ['a truncated clip', () => clip().slice(0, 100), 'audio/wav', 400],
    ['an empty body', () => new Uint8Array(0), 'audio/wav', 400],
    ['a webm clip', () => clip(), 'audio/webm', 415],
  ] as const)('%s is refused with no RPC and no Workers AI call', async (_label, bytes, contentType, status) => {
    const response = await transcribePOST(await transcribeRequest(bytes(), `studyId=${STUDY_ID}&language=ja`, contentType));

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code: expect.stringMatching(/^VOICE_/) });
    expect(rpcCalls).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
  });
});
