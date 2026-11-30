// @vitest-environment node
//
// Language-bound consent at the route boundary
// (AGENTS.md: "In a study with interview languages, the consent hash is of the
// chosen language's consent text. Greeting, interview and save name that
// language and are verified against the same hash, so a switched language
// fails consent ... A study without the setting sends and records no
// language.").
//
// Same harness as api.participant.cloudflare.test.ts: real configuration,
// readiness gate, participant authentication, request contexts, rate-limit
// plans and Durable Object client; only the WorkspaceStore object behind
// WORKSPACE_STORE is a scripted fake that records every RPC, and the provider
// factory is a spy. The fake keeps consent the way the real object does
// (cloudflare/workspace/participants.ts): recordConsent stores the digest the
// client computed, verifyConsent answers `accepted` only for that same digest
// at the same session and revision, `mismatch` otherwise, `missing` before any
// record.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

const afterMock = vi.hoisted(() => vi.fn());
vi.mock('next/server', async (importOriginal) => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: afterMock,
}));

const providerFactory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/providers')>(),
  getInterviewProvider: providerFactory,
}));

import { POST as consentPOST } from '@/app/api/consent/route';
import { POST as greetingPOST } from '@/app/api/greeting/route';
import { POST as interviewPOST } from '@/app/api/interview/route';
import { POST as savePOST } from '@/app/api/interviews/save/route';
import {
  createParticipantSessionToken,
  getParticipantSessionCookieName,
  PARTICIPANT_SESSION_HEADER_NAME,
} from '@/lib/auth';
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

const STUDY_ID = 'study-cf-languages';
const REVISION = 5;
const STUDY_MODEL = 'gemini-4-carbon';
// Language A is the study's second language, so its text is a translation:
// the route must hash the translation, not fall back to the default text.
const CONSENT_EN = 'Synthetic English consent text for the language study.';
const CONSENT_JA = '言語調査のための合成の日本語同意文。';
const LANGUAGE_A = 'ja';
const LANGUAGE_B = 'en';
const LINK_CODE = `${'L'.repeat(21)}_${'g'.repeat(21)}`;
const HANDLE = '9c2e4f6a-8b1d-4c3e-9f5a-7b6c5d4e3f2a';
const ADDRESS = '203.0.113.21';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const LINK_ID = sha256(LINK_CODE);

type RpcCall = { method: string; input: unknown };
type Handler = (input: never) => unknown;
type ConsentRpcInput = {
  participantSessionId: string;
  studyId: string;
  studyRevision: number;
  consentHash: string;
  now: number;
};

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, Handler> = {};
let study: StoredStudy;
/** The object's consent row: the digest recordConsent stored, if any. */
let recordedConsent: { hash: string; acceptedAt: number } | null = null;

const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async (input?: unknown) => {
      rpcCalls.push({ method: property, input });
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

function installRuntime(): void {
  const invocation: WorkerInvocation = {
    env: { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue },
    identity: { kind: 'address', address: ADDRESS },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

function languageConfig(overrides: Partial<StudyConfig> = {}): StudyConfig {
  return makeStudyConfig({
    id: STUDY_ID,
    name: 'Cloudflare language study',
    aiProvider: 'gemini',
    aiModel: STUDY_MODEL,
    consentText: CONSENT_EN,
    interviewLanguages: ['en', 'ja'],
    consentTextTranslations: { ja: CONSENT_JA },
    createdAt: 1_760_000_000_000,
    ...overrides,
  });
}

/** A study without the language setting: one consent text, no languages. */
function monolingualConfig(): StudyConfig {
  const config = languageConfig();
  delete config.interviewLanguages;
  delete config.consentTextTranslations;
  return config;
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

function consentRecord(hash: string, acceptedAt: number) {
  return { version: 1, participantSessionId: HANDLE, studyId: STUDY_ID, studyRevision: REVISION, consentHash: hash, acceptedAt };
}

function defaultHandlers(): Record<string, Handler> {
  return {
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study }),
    getParticipantLink: () => ({ status: 'found', link: linkRecord }),
    recordConsent: ((input: ConsentRpcInput) => {
      if (input.participantSessionId !== HANDLE || input.studyRevision !== REVISION) return { status: 'conflict' };
      if (recordedConsent && recordedConsent.hash !== input.consentHash) return { status: 'conflict' };
      recordedConsent ??= { hash: input.consentHash, acceptedAt: input.now };
      return { status: 'accepted', consent: consentRecord(recordedConsent.hash, recordedConsent.acceptedAt) };
    }) as Handler,
    verifyConsent: ((input: ConsentRpcInput) => {
      if (!recordedConsent) return { status: 'missing' };
      return input.participantSessionId === HANDLE && input.studyId === STUDY_ID
        && input.studyRevision === REVISION && input.consentHash === recordedConsent.hash
        ? { status: 'accepted', consent: consentRecord(recordedConsent.hash, recordedConsent.acceptedAt) }
        : { status: 'mismatch' };
    }) as Handler,
    admitParticipantRequest: () => ({ status: 'admitted' }),
    persistCompletedInterview: () => ({ status: 'created' }),
  };
}

const provider = {
  getInterviewGreeting: vi.fn(),
  generateInterviewResponse: vi.fn(),
  synthesizeInterview: vi.fn(),
};

function rpcMethods(): string[] {
  return rpcCalls.map(call => call.method);
}

function rpcInputs(method: string): Array<Record<string, unknown>> {
  return rpcCalls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>);
}

async function participantRequest(path: string, body: unknown): Promise<Request> {
  const token = await createParticipantSessionToken(
    { id: LINK_ID, studyId: STUDY_ID, studyRevision: REVISION, expiresAt: null },
    HANDLE,
  );
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `${getParticipantSessionCookieName(HANDLE)}=${token}`,
      [PARTICIPANT_SESSION_HEADER_NAME]: HANDLE,
    },
    body: JSON.stringify(body),
  });
}

const history = [
  { id: 'm1', role: 'ai' as const, content: 'What was onboarding like?', timestamp: 1 },
  { id: 'm2', role: 'user' as const, content: 'A synthetic answer.', timestamp: 2 },
];
const interviewBody = {
  history,
  participantProfile: null,
  questionProgress: { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
  currentContext: '',
};

function saveBody() {
  const interview = makeStoredInterview({ id: 'browser-id', studyId: STUDY_ID, transcript: history });
  return {
    id: interview.id,
    studyId: STUDY_ID,
    transcript: interview.transcript,
    participantProfile: interview.participantProfile,
    behaviorData: interview.behaviorData,
    createdAt: interview.createdAt,
  };
}

/** `language` is omitted entirely when undefined, as an older client sends it. */
function withLanguage<T extends object>(body: T, language: string | undefined): T & { language?: string } {
  return language === undefined ? body : { ...body, language };
}

const turns = {
  greeting: (language?: string) => participantRequest('/api/greeting', withLanguage({}, language)).then(greetingPOST),
  interview: (language?: string) => participantRequest('/api/interview', withLanguage(interviewBody, language)).then(interviewPOST),
  save: (language?: string) => participantRequest('/api/interviews/save', withLanguage(saveBody(), language)).then(savePOST),
};
const turnNames = Object.keys(turns) as Array<keyof typeof turns>;

async function consentIn(language: string | undefined): Promise<Response> {
  return consentPOST(await participantRequest('/api/consent', withLanguage({ studyId: STUDY_ID, disclosedTransport: 'direct' }, language)));
}

beforeEach(() => {
  for (const [name, value] of Object.entries(CLOUDFLARE_ENV)) vi.stubEnv(name, value);
  rpcCalls = [];
  recordedConsent = null;
  study = makeStoredStudy({ id: STUDY_ID, config: languageConfig(), revision: REVISION });
  handlers = defaultHandlers();
  cookieJar.clear();
  installRuntime();
  provider.getInterviewGreeting.mockResolvedValue('A synthetic greeting.');
  provider.generateInterviewResponse.mockResolvedValue({
    message: 'A synthetic follow-up.',
    questionAddressed: null,
    phaseTransition: null,
    profileUpdates: [],
    shouldConclude: false,
  });
  providerFactory.mockReturnValue(provider);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
  // No participant save on Cloudflare schedules in-process analysis.
  expect(afterMock).not.toHaveBeenCalled();
});

describe('consent is recorded against the chosen language\'s consent text', () => {
  it('consent in language A records the hash of A\'s translated text, never the text itself', async () => {
    const response = await consentIn(LANGUAGE_A);

    expect(response.status).toBe(200);
    expect(rpcInputs('recordConsent')).toEqual([
      expect.objectContaining({ participantSessionId: HANDLE, studyId: STUDY_ID, studyRevision: REVISION, consentHash: sha256(CONSENT_JA) }),
    ]);
    expect(JSON.stringify(rpcCalls)).not.toContain(CONSENT_JA);
  });
});

describe('a switched language fails consent at every participant route', () => {
  it.each(turnNames)('%s naming language B after consent in A is 428: verified against B\'s hash, no admission, provider or persist', async (turn) => {
    expect((await consentIn(LANGUAGE_A)).status).toBe(200);
    rpcCalls = [];

    const response = await turns[turn](LANGUAGE_B);

    expect(response.status).toBe(428);
    await expect(response.json()).resolves.toMatchObject({ code: 'CONSENT_REQUIRED' });
    // The route asked the object about B's consent text, not A's.
    expect(rpcInputs('verifyConsent')).toEqual([
      expect.objectContaining({ participantSessionId: HANDLE, studyId: STUDY_ID, studyRevision: REVISION, consentHash: sha256(CONSENT_EN) }),
    ]);
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it.each(turnNames)('%s with no language after consent in A is 428 (absent means the study\'s first language, B)', async (turn) => {
    expect((await consentIn(LANGUAGE_A)).status).toBe(200);
    rpcCalls = [];

    const response = await turns[turn](undefined);

    expect(response.status).toBe(428);
    expect(rpcInputs('verifyConsent')).toEqual([expect.objectContaining({ consentHash: sha256(CONSENT_EN) })]);
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('consent cannot be re-recorded in B to switch: the object refuses a second digest, and B stays refused', async () => {
    expect((await consentIn(LANGUAGE_A)).status).toBe(200);

    const switched = await consentIn(LANGUAGE_B);
    expect(switched.status).not.toBe(200);
    expect(rpcInputs('recordConsent').map(input => input.consentHash)).toEqual([sha256(CONSENT_JA), sha256(CONSENT_EN)]);

    expect((await turns.greeting(LANGUAGE_B)).status).toBe(428);
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('the consented language passes consent at every participant route', () => {
  it('greeting and interview naming A are verified against A\'s hash and run in A only', async () => {
    expect((await consentIn(LANGUAGE_A)).status).toBe(200);
    rpcCalls = [];

    const greeting = await turns.greeting(LANGUAGE_A);
    const interview = await turns.interview(LANGUAGE_A);

    expect(greeting.status).toBe(200);
    expect(interview.status).toBe(200);
    expect(rpcInputs('verifyConsent').map(input => input.consentHash)).toEqual([sha256(CONSENT_JA), sha256(CONSENT_JA)]);
    expect(rpcInputs('admitParticipantRequest').map(input => input.operation)).toEqual(['greeting', 'interview']);
    // The interviewer is told to conduct the session in A alone.
    expect(provider.getInterviewGreeting).toHaveBeenCalledOnce();
    expect(provider.getInterviewGreeting.mock.calls[0][0]).toMatchObject({ interviewLanguages: [LANGUAGE_A] });
    expect(provider.generateInterviewResponse).toHaveBeenCalledOnce();
    expect(provider.generateInterviewResponse.mock.calls[0][1]).toMatchObject({ interviewLanguages: [LANGUAGE_A] });
  });

  it('save naming A persists once with A\'s consent hash and records interviewLanguage A', async () => {
    expect((await consentIn(LANGUAGE_A)).status).toBe(200);
    rpcCalls = [];

    const response = await turns.save(LANGUAGE_A);

    expect(response.status).toBe(200);
    expect(rpcInputs('verifyConsent')).toEqual([expect.objectContaining({ consentHash: sha256(CONSENT_JA) })]);
    const persisted = rpcInputs('persistCompletedInterview');
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      consent: { participantSessionId: HANDLE, studyId: STUDY_ID, studyRevision: REVISION, consentHash: sha256(CONSENT_JA) },
      interview: expect.objectContaining({ consentHash: sha256(CONSENT_JA), interviewLanguage: LANGUAGE_A }),
    });
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('a language the study does not offer is refused before any consent RPC', () => {
  it.each(['ko', 'xx', 'EN'])('language %s at consent, greeting, interview and save is 400 with no consent RPC', async (language) => {
    const responses = [
      await consentIn(language),
      ...await Promise.all(turnNames.map(turn => turns[turn](language))),
    ];

    for (const response of responses) {
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ code: 'LANGUAGE_NOT_OFFERED' });
    }
    expect(rpcMethods()).not.toContain('recordConsent');
    expect(rpcMethods()).not.toContain('verifyConsent');
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('a study without interview languages sends and records no language', () => {
  beforeEach(() => {
    study = makeStoredStudy({ id: STUDY_ID, config: monolingualConfig(), revision: REVISION });
  });

  it('consent, greeting, interview and save use the one consent text, and nothing names a language', async () => {
    expect((await consentIn(undefined)).status).toBe(200);
    const greeting = await turns.greeting(undefined);
    const interview = await turns.interview(undefined);
    const save = await turns.save(undefined);

    expect([greeting.status, interview.status, save.status]).toEqual([200, 200, 200]);
    expect(rpcInputs('recordConsent')).toEqual([expect.objectContaining({ consentHash: sha256(CONSENT_EN) })]);
    expect(rpcInputs('verifyConsent').map(input => input.consentHash)).toEqual([
      sha256(CONSENT_EN), sha256(CONSENT_EN), sha256(CONSENT_EN),
    ]);
    // The provider receives the study unchanged: no language instruction.
    expect(provider.getInterviewGreeting.mock.calls[0][0]).not.toHaveProperty('interviewLanguages');
    expect(provider.generateInterviewResponse.mock.calls[0][1]).not.toHaveProperty('interviewLanguages');
    // The saved record and its frozen analysis input carry no language.
    const [persisted] = rpcInputs('persistCompletedInterview');
    expect(persisted.interview).not.toHaveProperty('interviewLanguage');
    expect(persisted.initialAnalysis).not.toHaveProperty('interviewLanguage');
    expect(JSON.stringify(rpcCalls)).not.toMatch(/"(interviewLanguage|interviewLanguages|language)"/);
  });

  it('a language other than the implicit default is still refused before any consent RPC', async () => {
    const response = await turns.greeting(LANGUAGE_A);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'LANGUAGE_NOT_OFFERED' });
    expect(rpcMethods()).not.toContain('verifyConsent');
    expect(providerFactory).not.toHaveBeenCalled();
  });
});
