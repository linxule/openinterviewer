// @vitest-environment node
//
// The participant flow at the route boundary: link creation and exchange,
// link management, the session re-check, consent, greeting/interview
// admission, immutable save with its initial analysis job, and researcher
// preview. Real configuration, readiness gate, participant and researcher
// authentication, request contexts, rate-limit plans and Durable Object
// client; only the WorkspaceStore object behind WORKSPACE_STORE is a scripted
// fake that records every RPC, and the provider factory is a spy. The
// object's own transactions are exercised against real SQLite in
// tests/workers/.

import { createHash, createHmac } from 'node:crypto';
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

import { GET as exchangeGET, POST as generateLinkPOST } from '@/app/api/generate-link/route';
import { DELETE as linksDELETE, GET as linksGET } from '@/app/api/studies/[id]/participant-links/route';
import { POST as consentPOST } from '@/app/api/consent/route';
import { POST as greetingPOST } from '@/app/api/greeting/route';
import { POST as interviewPOST } from '@/app/api/interview/route';
import { POST as savePOST } from '@/app/api/interviews/save/route';
import { POST as synthesisPOST } from '@/app/api/synthesis/route';
import {
  createParticipantSessionToken,
  createSessionToken,
  getParticipantSessionCookieName,
  PARTICIPANT_SESSION_HEADER_NAME,
  SESSION_COOKIE_NAME,
} from '@/lib/auth';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  WORKER_INVOCATION_ACCESSOR,
  type AdmissionIdentity,
  type WorkerInvocation,
} from '@/lib/runtime/workerInvocation';
import { ANALYSIS_INPUT_SCHEMA_VERSION } from '@/lib/storage/analysisProtocol';
import { RESEARCHER_AI_POLICY } from '@/lib/researcherAiBudget';
import type { StoredStudy } from '@/types';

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

const STUDY_ID = 'study-cf-participant';
const REVISION = 3;
// The study's explicit model; deliberately not the provider default.
const STUDY_MODEL = 'gemini-4-carbon';
const CONSENT_TEXT = 'Synthetic consent text for the Cloudflare participant flow.';
const LINK_CODE = `${'Q'.repeat(21)}_${'r'.repeat(21)}`;
const HANDLE = '3f0c9a52-7c1e-4b8e-9a51-1d2e3f4a5b6c';
const ADDRESS = '203.0.113.7';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const LINK_ID = sha256(LINK_CODE);
const CONSENT_HASH = sha256(CONSENT_TEXT);

type RpcCall = { method: string; input: unknown };
type Handler = (input: never) => unknown;

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, Handler> = {};

// Every RPC is recorded; an unscripted one throws, which the client maps to
// unavailable/ambiguous, and tests assert on the recorded list.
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

function installRuntime(
  identity: AdmissionIdentity | null = { kind: 'address', address: ADDRESS },
  bindings: Record<string, unknown> = { WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue },
): void {
  const invocation: WorkerInvocation = { env: { ...CLOUDFLARE_ENV, ...bindings }, identity, source: 'fetch' };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

function canonicalStudy(overrides: Partial<StoredStudy> = {}): StoredStudy {
  const config = makeStudyConfig({
    id: STUDY_ID,
    name: 'Cloudflare participant study',
    aiProvider: 'gemini',
    aiModel: STUDY_MODEL,
    consentText: CONSENT_TEXT,
    createdAt: 1_760_000_000_000,
  });
  return makeStoredStudy({ id: STUDY_ID, config, revision: REVISION, ...overrides });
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

const acceptedConsent = {
  status: 'accepted',
  consent: {
    version: 1,
    participantSessionId: HANDLE,
    studyId: STUDY_ID,
    studyRevision: REVISION,
    consentHash: CONSENT_HASH,
    acceptedAt: 1_760_000_100_000,
  },
};

function defaultHandlers(): Record<string, Handler> {
  return {
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study: canonicalStudy() }),
    getParticipantLink: () => ({ status: 'found', link: linkRecord }),
    verifyConsent: () => acceptedConsent,
    admitParticipantRequest: () => ({ status: 'admitted' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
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

async function researcherRequest(
  url: string,
  init: { method: string; body?: string; preview?: boolean },
): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method: init.method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `${SESSION_COOKIE_NAME}=${token}`,
      ...(init.preview ? { 'X-OpenInterviewer-Preview': '1' } : {}),
    },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
}

const history = [
  { id: 'm1', role: 'ai' as const, content: 'What was onboarding like?', timestamp: 1 },
  { id: 'm2', role: 'user' as const, content: 'A synthetic answer.', timestamp: 2 },
];
const behaviorData = { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] };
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

beforeEach(() => {
  for (const [name, value] of Object.entries(CLOUDFLARE_ENV)) vi.stubEnv(name, value);
  rpcCalls = [];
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
  provider.synthesizeInterview.mockResolvedValue({
    value: {
      statedPreferences: [],
      revealedPreferences: [],
      themes: [],
      contradictions: [],
      keyInsights: ['A synthetic insight.'],
      bottomLine: 'A synthetic bottom line.',
    },
    execution: { provider: 'gemini', requestedModel: STUDY_MODEL, model: `${STUDY_MODEL}-001` },
  });
  providerFactory.mockReturnValue(provider);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
});

describe('deployment readiness gate', () => {
  it('a not-ready deployment refuses every participant and link mutation before storage or provider use', async () => {
    installRuntime(undefined, { WORKSPACE_STORE: workspaceNamespace });

    const responses = [
      await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID })),
      await greetingPOST(await participantRequest('/api/greeting', {})),
      await interviewPOST(await participantRequest('/api/interview', interviewBody)),
      await savePOST(await participantRequest('/api/interviews/save', saveBody())),
      await synthesisPOST(await researcherRequest(`${ORIGIN}/api/synthesis`, {
        method: 'POST',
        preview: true,
        body: JSON.stringify({ studyId: STUDY_ID, history, behaviorData, participantProfile: null }),
      })),
      await generateLinkPOST(await researcherRequest(`${ORIGIN}/api/generate-link`, {
        method: 'POST',
        body: JSON.stringify({ studyConfig: { id: STUDY_ID } }),
      })),
      await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${LINK_CODE}`)),
      await linksDELETE(
        await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/participant-links`, {
          method: 'DELETE',
          body: JSON.stringify({ linkId: LINK_ID }),
        }),
        { params: Promise.resolve({ id: STUDY_ID }) },
      ),
    ];

    for (const response of responses) {
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ code: 'DEPLOYMENT_NOT_READY', retryable: false });
    }
    expect(rpcCalls).toEqual([]);
    expect(providerFactory).not.toHaveBeenCalled();
    expect(afterMock).not.toHaveBeenCalled();
  });
});

describe('Workers subrequest refusal', () => {
  it('greeting, interview and save refuse a subrequest identity before any store or provider call', async () => {
    installRuntime({ kind: 'subrequest' });

    const greeting = await greetingPOST(await participantRequest('/api/greeting', {}));
    const interview = await interviewPOST(await participantRequest('/api/interview', interviewBody));
    const save = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    for (const response of [greeting, interview, save]) {
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: 'Participant requests must come directly from a browser.',
        retryable: false,
      });
    }
    expect(rpcCalls).toEqual([]);
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('participant link exchange', () => {
  it('exchanges the code by digest, sets a tab-scoped HttpOnly cookie and is never cached', async () => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce(HANDLE);

    const response = await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${LINK_CODE}`));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toContain(`participant-session-${HANDLE}=`);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    expect(body).toMatchObject({ valid: true, data: { sessionHandle: HANDLE, aiTransport: 'direct' } });
    expect(body.data.studyConfig).not.toHaveProperty('interviewerInstructions');
    // Exchange, then the new session's own authority re-check.
    expect(rpcInputs('getParticipantLink')).toEqual([
      expect.objectContaining({ linkId: LINK_ID, purpose: 'exchange' }),
      expect.objectContaining({ linkId: LINK_ID, purpose: 'session' }),
    ]);
    expect(JSON.stringify(rpcCalls)).not.toContain(LINK_CODE);
  });

  it('a draining workspace starts no new collection: 503, no cookie, never cached', async () => {
    handlers.getParticipantLink = () => ({ status: 'held', reason: 'maintenance' });

    const response = await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${LINK_CODE}`));

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    await expect(response.json()).resolves.toEqual({
      valid: false,
      error: 'New interviews cannot start right now. Please try again later.',
      retryable: true,
      reason: 'maintenance',
    });
    expect(rpcMethods()).toEqual(['getParticipantLink']);
  });

  it('an unknown, expired or revoked code is 403 without a cookie', async () => {
    handlers.getParticipantLink = () => ({ status: 'revoked' });

    const response = await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${LINK_CODE}`));

    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('participant link creation', () => {
  function mint(url = `${ORIGIN}/api/generate-link`) {
    return researcherRequest(url, { method: 'POST', body: JSON.stringify({ studyConfig: { id: STUDY_ID } }) });
  }

  it('persists only the code digest and builds the URL from APP_BASE_URL, never the request host', async () => {
    handlers.createParticipantLink = (input: { linkId: string; studyId: string; studyRevision: number; expiresAt: number | null; now: number }) => ({
      status: 'created',
      link: { ...linkRecord, id: input.linkId, expiresAt: input.expiresAt, createdAt: input.now },
    });

    const response = await generateLinkPOST(await mint('https://attacker.invalid/api/generate-link'));
    const body = await response.json() as { token: string; url: string };

    expect(response.status).toBe(200);
    expect(body.url).toBe(`${ORIGIN}/p/${body.token}`);
    const [created] = rpcInputs('createParticipantLink');
    expect(created).toMatchObject({ studyId: STUDY_ID, studyRevision: REVISION, linkId: sha256(body.token) });
    expect(created.expiresAt).toBe((created.now as number) + 30 * 24 * 60 * 60 * 1000);
    expect(JSON.stringify(rpcCalls)).not.toContain(body.token);
  });

  it.each([
    [{ status: 'revision-stale' }, 409],
    [{ status: 'links-disabled' }, 409],
    [{ status: 'quota-exceeded' }, 409],
    [{ status: 'study-not-found' }, 404],
  ])('maps the write-boundary outcome %o to %i without a link', async (outcome, status) => {
    handlers.createParticipantLink = () => outcome;

    const response = await generateLinkPOST(await mint());
    const body = await response.json();

    expect(response.status).toBe(status);
    expect(body).not.toHaveProperty('token');
    expect(body).not.toHaveProperty('url');
  });

  it.each([
    ['maintenance', {
      error: 'Participant links cannot be created while this workspace is under maintenance.',
      retryable: true,
      reason: 'maintenance',
    }],
    ['recovery-epoch-mismatch', {
      error: 'Participant links cannot be created because this workspace is unavailable. Its operator must restore it.',
      retryable: false,
      reason: 'workspace-unavailable',
    }],
  ] as const)('a %s hold refuses link creation with copy for its public reason', async (reason, body) => {
    handlers.createParticipantLink = () => ({ status: 'held', reason });

    const response = await generateLinkPOST(await mint());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual(body);
  });

  it('an RPC failure is a retryable 503, never a link', async () => {
    const response = await generateLinkPOST(await mint());

    expect(rpcMethods()).toContain('createParticipantLink');
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
  });

  it('an oversized body is refused before authentication or storage', async () => {
    const response = await generateLinkPOST(new Request(`${ORIGIN}/api/generate-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studyConfig: { id: STUDY_ID }, padding: 'x'.repeat(150_000) }),
    }));

    expect(response.status).toBe(413);
    expect(rpcCalls).toEqual([]);
  });
});

describe('participant link management', () => {
  const params = { params: Promise.resolve({ id: STUDY_ID }) };

  it('lists metadata through the workspace store and is never cached', async () => {
    const metadata = { id: LINK_ID, studyRevision: REVISION, createdAt: 1, expiresAt: null, revokedAt: null };
    handlers.listParticipantLinks = () => ({ status: 'ok', links: [metadata], truncated: false });

    const response = await linksGET(
      await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/participant-links`, { method: 'GET' }),
      params,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ links: [metadata], truncated: false });
    expect(rpcInputs('listParticipantLinks')).toEqual([
      expect.objectContaining({ studyId: STUDY_ID, maximum: 1_000 }),
    ]);
  });

  it('a list the store cannot read is a retryable 503', async () => {
    const response = await linksGET(
      await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/participant-links`, { method: 'GET' }),
      params,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
  });

  it('revokes through the store and refuses while held', async () => {
    const revoke = () => researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/participant-links`, {
      method: 'DELETE',
      body: JSON.stringify({ linkId: LINK_ID }),
    });
    handlers.revokeParticipantLink = () => ({ status: 'revoked', revokedAt: 1_760_000_200_000 });

    const revoked = await linksDELETE(await revoke(), params);
    expect(revoked.status).toBe(200);
    await expect(revoked.json()).resolves.toEqual({
      link: { id: LINK_ID, revoked: true, revokedAt: 1_760_000_200_000 },
    });
    expect(rpcInputs('revokeParticipantLink')).toEqual([
      expect.objectContaining({ studyId: STUDY_ID, linkId: LINK_ID }),
    ]);

    handlers.revokeParticipantLink = () => ({ status: 'held', reason: 'maintenance' });
    const held = await linksDELETE(await revoke(), params);
    expect(held.status).toBe(503);
    await expect(held.json()).resolves.toMatchObject({ reason: 'maintenance', retryable: true });
  });
});

describe('server-recorded consent', () => {
  it('records the session, current revision and consent digest, never the consent text', async () => {
    handlers.recordConsent = () => acceptedConsent;

    const response = await consentPOST(await participantRequest('/api/consent', {
      studyId: STUDY_ID,
      disclosedTransport: 'direct',
      acceptedAt: 1,
      consentHash: 'client-controlled',
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      preview: false,
      acceptedAt: acceptedConsent.consent.acceptedAt,
    });
    const [recorded] = rpcInputs('recordConsent');
    expect(recorded).toMatchObject({
      participantSessionId: HANDLE,
      studyId: STUDY_ID,
      studyRevision: REVISION,
      consentHash: CONSENT_HASH,
    });
    expect(JSON.stringify(rpcCalls)).not.toContain(CONSENT_TEXT);
  });

  it.each([
    ['maintenance', true, 'maintenance', 'Consent cannot be recorded right now. Please try again later.'],
    [
      'recovery-epoch-mismatch',
      false,
      'workspace-unavailable',
      'Consent cannot be recorded because this study is unavailable. Please contact the researcher.',
    ],
  ] as const)('a %s hold that begins after the session check is a 503 with only the public reason', async (
    reason,
    retryable,
    publicReason,
    error,
  ) => {
    handlers.recordConsent = () => ({ status: 'held', reason });

    const response = await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'direct' }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error, retryable, reason: publicReason });
  });
});

describe('greeting and interview admission', () => {
  it('admits through the store with salted counter keys, then calls the canonical study provider', async () => {
    const response = await greetingPOST(await participantRequest('/api/greeting', {
      studyConfig: { id: STUDY_ID, aiProvider: 'claude', aiModel: 'claude-haiku-4-5' },
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ greeting: 'A synthetic greeting.' });
    const [admission] = rpcInputs('admitParticipantRequest');
    expect(admission.operation).toBe('greeting');
    const counters = admission.counters as Array<{ key: string }>;
    expect(counters).toHaveLength(3);
    for (const counter of counters) expect(counter.key).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(admission)).not.toContain(HANDLE);
    expect(JSON.stringify(admission)).not.toContain(ADDRESS);
    // Consent is verified before any budget is charged.
    expect(rpcMethods().indexOf('verifyConsent')).toBeLessThan(rpcMethods().indexOf('admitParticipantRequest'));
    expect(providerFactory.mock.calls[0][0]).toMatchObject({ aiProvider: 'gemini', aiModel: STUDY_MODEL });
    expect(providerFactory.mock.calls[0][1]).toMatchObject({ geminiApiKey: CLOUDFLARE_ENV.GEMINI_API_KEY });
  });

  it('interview admission uses the interview budget set', async () => {
    const response = await interviewPOST(await participantRequest('/api/interview', interviewBody));

    expect(response.status).toBe(200);
    const [admission] = rpcInputs('admitParticipantRequest');
    expect(admission.operation).toBe('interview');
    expect(admission.counters).toHaveLength(5);
    expect(provider.generateInterviewResponse).toHaveBeenCalledOnce();
  });

  it('a body that names another provider and model cannot steer the interview adapter', async () => {
    const response = await interviewPOST(await participantRequest('/api/interview', {
      ...interviewBody,
      studyConfig: { id: STUDY_ID, aiProvider: 'claude', aiModel: 'claude-haiku-4-5' },
    }));

    expect(response.status).toBe(200);
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(providerFactory.mock.calls[0][0]).toMatchObject({ id: STUDY_ID, aiProvider: 'gemini', aiModel: STUDY_MODEL });
    // Keys come from the Worker env, never from the request.
    expect(providerFactory.mock.calls[0][1]).toMatchObject({
      geminiApiKey: CLOUDFLARE_ENV.GEMINI_API_KEY,
      anthropicApiKey: null,
      openaiApiKey: null,
      openrouterApiKey: null,
    });
    expect(provider.generateInterviewResponse.mock.calls[0][1]).toMatchObject({
      id: STUDY_ID,
      aiProvider: 'gemini',
      aiModel: STUDY_MODEL,
    });
    expect(JSON.stringify(providerFactory.mock.calls)).not.toContain('claude');
  });

  it('a limited budget is 429 with Retry-After and no provider call', async () => {
    handlers.admitParticipantRequest = () => ({ status: 'limited', rejectedIndex: 1, retryAfterSeconds: 120 });

    for (const response of [
      await greetingPOST(await participantRequest('/api/greeting', {})),
      await interviewPOST(await participantRequest('/api/interview', interviewBody)),
    ]) {
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('120');
    }
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it.each([
    ['maintenance', {
      error: 'This interview is paused for maintenance. Please try again later.',
      retryable: true,
      reason: 'maintenance',
    }],
    ['recovery-epoch-mismatch', {
      error: 'This interview is unavailable right now. Please contact the researcher.',
      retryable: false,
      reason: 'workspace-unavailable',
    }],
  ] as const)('a %s hold that begins after the session check refuses admission as a held workspace, not a limiter failure', async (
    reason,
    body,
  ) => {
    handlers.admitParticipantRequest = () => ({ status: 'held', reason });

    for (const response of [
      await greetingPOST(await participantRequest('/api/greeting', {})),
      await interviewPOST(await participantRequest('/api/interview', interviewBody)),
    ]) {
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual(body);
    }
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('missing consent is 428 before any budget or provider use', async () => {
    handlers.verifyConsent = () => ({ status: 'missing' });

    for (const response of [
      await greetingPOST(await participantRequest('/api/greeting', {})),
      await interviewPOST(await participantRequest('/api/interview', interviewBody)),
    ]) {
      expect(response.status).toBe(428);
      await expect(response.json()).resolves.toMatchObject({ code: 'CONSENT_REQUIRED' });
    }
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('immutable save with its initial durable job', () => {
  it('persists once with consent binding and frozen explicit-model inputs; no after() and no provider', async () => {
    expect(DEFAULT_MODEL_BY_PROVIDER.gemini).not.toBe(STUDY_MODEL);
    handlers.persistCompletedInterview = () => ({ status: 'created' });

    const response = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, id: `session-${HANDLE}`, created: true });
    const persisted = rpcInputs('persistCompletedInterview');
    expect(persisted).toHaveLength(1);
    const [input] = persisted;
    expect(input).toMatchObject({
      expectedStudyRevision: REVISION,
      allowDisabledLinks: false,
      identity: { participantSessionId: HANDLE, linkId: LINK_ID },
      consent: { participantSessionId: HANDLE, studyId: STUDY_ID, studyRevision: REVISION, consentHash: CONSENT_HASH },
      initialAnalysis: {
        inputSchemaVersion: ANALYSIS_INPUT_SCHEMA_VERSION,
        studyRevision: REVISION,
        requestedProvider: 'gemini',
        requestedModel: STUDY_MODEL,
        studyConfig: expect.objectContaining({ id: STUDY_ID, aiProvider: 'gemini', aiModel: STUDY_MODEL }),
      },
      interview: expect.objectContaining({
        id: `session-${HANDLE}`,
        studyId: STUDY_ID,
        synthesis: null,
        studyRevision: REVISION,
        consentHash: CONSENT_HASH,
        conductedByProvider: 'gemini',
        conductedByModel: STUDY_MODEL,
        participantLinkId: LINK_ID,
      }),
    });
    expect(input.initialJobId).toMatch(/^[a-f0-9-]{36}$/);
    const ratePlan = input.ratePlan as Array<{ key: string }>;
    expect(ratePlan).toHaveLength(4);
    for (const row of ratePlan) expect(row.key).toMatch(/^interview-rate:[a-f0-9]{64}:\d+$/);
    // The binding carries the consent digest only (the frozen study config
    // holds the researcher's consent text as part of the study).
    expect(input.consent).not.toHaveProperty('consentText');
    expect(afterMock).not.toHaveBeenCalled();
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'link-inactive' }, 403, { error: 'Participant link is no longer active.' }],
    [{ status: 'consent-required' }, 428, {
      error: 'Verified participant consent is required before saving.',
      code: 'CONSENT_REQUIRED',
    }],
    [{ status: 'held', reason: 'maintenance' }, 503, {
      error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
      retryable: true,
      reason: 'maintenance',
    }],
    [{ status: 'held', reason: 'workspace-identity-mismatch' }, 503, {
      error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
      retryable: true,
      reason: 'workspace-unavailable',
    }],
    [{ status: 'revision-stale' }, 409, {
      error: 'This study changed before the interview could be saved. Restart with the latest study link.',
    }],
    [{ status: 'rate-limited' }, 429, {
      error: 'Too many save attempts. Please wait before trying again.',
      retryable: true,
    }],
    [{ status: 'duplicate' }, 200, { success: true, id: `session-${HANDLE}`, created: false, duplicate: true }],
    [{ status: 'conflict' }, 409, { error: 'An interview with this id already exists with different content.' }],
    [{ status: 'study-not-found' }, 404, { error: 'This study is no longer active.' }],
    [{ status: 'links-disabled' }, 403, { error: 'Participant links have been disabled for this study.' }],
  ])('maps the write-boundary outcome %o to %i and never schedules analysis', async (outcome, status, body) => {
    handlers.persistCompletedInterview = () => outcome;

    const response = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual(body);
    expect(afterMock).not.toHaveBeenCalled();
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'id-collision' }],
    [{ status: 'persisted' }],
  ])('an unrecognized persist outcome %o is a retryable 503, never success', async (outcome) => {
    handlers.persistCompletedInterview = () => outcome;

    const response = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
      retryable: true,
    });
    expect(afterMock).not.toHaveBeenCalled();
    expect(providerFactory).not.toHaveBeenCalled();
    // The durable client closes the reply set: an out-of-union status becomes
    // ambiguous there and is logged by operation, never by reply content.
    const logged = vi.mocked(console.error).mock.calls.map(([line]) => String(line));
    expect(logged.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
      event: 'workspace.store',
      operation: 'persistCompletedInterview',
      reason: 'unknown-outcome',
    }));
    expect(logged.join('\n')).not.toContain(outcome.status);
  });

  it('an RPC failure after submission is a retryable 503, never success', async () => {
    const response = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    expect(rpcMethods()).toContain('persistCompletedInterview');
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
    expect(afterMock).not.toHaveBeenCalled();
  });

  it('the route-level consent check still refuses before persistence', async () => {
    handlers.verifyConsent = () => ({ status: 'mismatch' });

    const response = await savePOST(await participantRequest('/api/interviews/save', saveBody()));

    expect(response.status).toBe(428);
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
  });
});

describe('steady-state workspace holds on participant routes', () => {
  // What the object answers while it stays held: every participant-session
  // operation is refused, the session's own link check included, while reads
  // (study, consent verification) stay open. The request stops at the link
  // check, and the resolver reports the hold so each route answers with its
  // held-workspace copy and public reason, not a generic storage failure.
  function holdWorkspace(reason: 'maintenance' | 'recovery-epoch-mismatch') {
    const held = () => ({ status: 'held', reason });
    handlers.readiness = () => (reason === 'maintenance'
      ? { status: 'ready', maintenance: 'frozen' }
      : { status: 'held', reason });
    handlers.getParticipantLink = held;
    handlers.recordConsent = held;
    handlers.admitParticipantRequest = held;
    handlers.persistCompletedInterview = held;
  }

  async function participantResponses() {
    return {
      consent: await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID })),
      greeting: await greetingPOST(await participantRequest('/api/greeting', {})),
      interview: await interviewPOST(await participantRequest('/api/interview', interviewBody)),
      save: await savePOST(await participantRequest('/api/interviews/save', saveBody())),
    };
  }

  it.each([
    ['maintenance', 'a frozen workspace', {
      consent: {
        error: 'Consent cannot be recorded right now. Please try again later.',
        retryable: true,
        reason: 'maintenance',
      },
      greeting: {
        error: 'This interview is paused for maintenance. Please try again later.',
        retryable: true,
        reason: 'maintenance',
      },
      interview: {
        error: 'This interview is paused for maintenance. Please try again later.',
        retryable: true,
        reason: 'maintenance',
      },
      save: {
        error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
        retryable: true,
        reason: 'maintenance',
      },
    }],
    ['recovery-epoch-mismatch', 'an epoch hold', {
      consent: {
        error: 'Consent cannot be recorded because this study is unavailable. Please contact the researcher.',
        retryable: false,
        reason: 'workspace-unavailable',
      },
      greeting: {
        error: 'This interview is unavailable right now. Please contact the researcher.',
        retryable: false,
        reason: 'workspace-unavailable',
      },
      interview: {
        error: 'This interview is unavailable right now. Please contact the researcher.',
        retryable: false,
        reason: 'workspace-unavailable',
      },
      // The participant keeps the transcript and retries the save.
      save: {
        error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
        retryable: true,
        reason: 'workspace-unavailable',
      },
    }],
  ] as const)(
    'a %s hold (%s) refuses consent, greeting, interview and save with the held response before any work',
    async (reason, _label, expected) => {
      holdWorkspace(reason);

      const responses = await participantResponses();

      for (const [route, response] of Object.entries(responses)) {
        expect(response.status, route).toBe(503);
        expect(response.headers.get('cache-control'), route).toBe('no-store');
        await expect(response.json(), route).resolves.toEqual(expected[route as keyof typeof expected]);
      }
      const logged = vi.mocked(console.error).mock.calls.map(([line]) => JSON.parse(String(line)));
      for (const route of ['/api/consent', '/api/greeting', '/api/interview', '/api/interviews/save']) {
        expect(logged).toContainEqual(expect.objectContaining({
          event: 'workspace.store',
          route,
          status: 503,
          reason: reason === 'maintenance' ? 'maintenance-hold' : 'epoch-mismatch',
        }));
      }
      expect(new Set(rpcMethods())).toEqual(new Set(['getParticipantLink']));
      expect(providerFactory).not.toHaveBeenCalled();
      expect(afterMock).not.toHaveBeenCalled();
    },
  );
});

describe('researcher preview under maintenance', () => {
  function previewSynthesis() {
    return researcherRequest(`${ORIGIN}/api/synthesis`, {
      method: 'POST',
      preview: true,
      body: JSON.stringify({ studyId: STUDY_ID, history, behaviorData, participantProfile: null }),
    });
  }

  it('preview synthesis runs while draining and never persists', async () => {
    handlers.readiness = () => ({ status: 'ready', maintenance: 'draining' });

    const response = await synthesisPOST(await previewSynthesis());

    expect(response.status).toBe(200);
    expect(provider.synthesizeInterview).toHaveBeenCalledOnce();
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
    expect(rpcMethods().every(method => ['getStudy', 'readiness', 'admitResearcherAiRequest'].includes(method))).toBe(true);
  });

  it.each(['frozen', 'recovery'] as const)('preview synthesis is refused while %s, before the provider', async (maintenance) => {
    handlers.readiness = () => ({ status: 'ready', maintenance });

    const response = await synthesisPOST(await previewSynthesis());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true, reason: 'maintenance' });
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('preview greeting is refused for a held workspace, before the provider', async () => {
    handlers.readiness = () => ({ status: 'held', reason: 'recovery-epoch-mismatch' });

    const response = await greetingPOST(await researcherRequest(`${ORIGIN}/api/greeting`, {
      method: 'POST',
      preview: true,
      body: JSON.stringify({ studyId: STUDY_ID }),
    }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: false, reason: 'workspace-unavailable' });
    expect(providerFactory).not.toHaveBeenCalled();
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
  });
});

describe('researcher AI budget on preview routes', () => {
  const SALT = CLOUDFLARE_ENV.RATE_LIMIT_SALT;
  const hmac = (text: string) => createHmac('sha256', SALT).update(text).digest('hex');

  const previews = {
    greeting: () => researcherRequest(`${ORIGIN}/api/greeting`, {
      method: 'POST', preview: true, body: JSON.stringify({ studyId: STUDY_ID }),
    }).then(greetingPOST),
    interview: () => researcherRequest(`${ORIGIN}/api/interview`, {
      method: 'POST', preview: true, body: JSON.stringify({ ...interviewBody, studyId: STUDY_ID }),
    }).then(interviewPOST),
    synthesis: () => researcherRequest(`${ORIGIN}/api/synthesis`, {
      method: 'POST', preview: true, body: JSON.stringify({ studyId: STUDY_ID, history, behaviorData, participantProfile: null }),
    }).then(synthesisPOST),
  };
  const providerCall = {
    greeting: provider.getInterviewGreeting,
    interview: provider.generateInterviewResponse,
    synthesis: provider.synthesizeInterview,
  };
  const operations = Object.keys(previews) as Array<keyof typeof previews>;

  it.each(operations)('a %s preview charges the workspace budget once, with salted researcher keys, before the provider', async (operation) => {
    const response = await previews[operation]();

    expect(response.status).toBe(200);
    expect(providerCall[operation]).toHaveBeenCalledOnce();
    const [admission, ...more] = rpcInputs('admitResearcherAiRequest');
    expect(more).toEqual([]);
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    const policy = RESEARCHER_AI_POLICY[operation];
    const counters = admission.counters as Array<{ key: string; maximum: number; windowSeconds: number }>;
    expect(admission.operation).toBe(operation);
    expect(counters).toHaveLength(2);
    expect(counters[0]).toMatchObject(policy.session);
    expect(counters[0].key).toMatch(/^[a-f0-9]{64}$/);
    expect(counters[1]).toEqual({
      key: hmac(`researcher-ai:${operation}:researcher:${policy.researcher.windowSeconds}:workspace`),
      ...policy.researcher,
    });
    expect(JSON.stringify(admission)).not.toContain('researcher-ai:');
  });

  it('the session scope follows the signed-in session; the workspace scope is shared by every session', async () => {
    await previews.greeting();
    await new Promise(resolve => setTimeout(resolve, 1_100)); // a later iat signs a different token
    await previews.greeting();
    const [first, second] = rpcInputs('admitResearcherAiRequest').map(input => input.counters as Array<{ key: string }>);
    expect(first[0].key).not.toBe(second[0].key);
    expect(first[1].key).toBe(second[1].key);
  });

  it.each(operations)('a limited %s preview is 429 with Retry-After and never reaches the provider', async (operation) => {
    handlers.admitResearcherAiRequest = () => ({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 42 });

    const response = await previews[operation]();

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('42');
    await expect(response.json()).resolves.toEqual({
      error: 'Too many AI requests from this workspace. Please wait before trying again.',
      retryable: true,
    });
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it.each(operations)('an unusable budget store fails a %s preview closed (503) before the provider', async (operation) => {
    delete handlers.admitResearcherAiRequest;

    const response = await previews[operation]();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('a hold reported by the budget (maintenance began after readiness) is the held-workspace 503', async () => {
    handlers.admitResearcherAiRequest = () => ({ status: 'held', reason: 'maintenance' });

    const response = await previews.synthesis();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ reason: 'maintenance', retryable: true });
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('a participant greeting or interview never charges the researcher budget', async () => {
    await greetingPOST(await participantRequest('/api/greeting', {}));
    await interviewPOST(await participantRequest('/api/interview', interviewBody));
    expect(rpcMethods()).toContain('admitParticipantRequest');
    expect(rpcMethods()).not.toContain('admitResearcherAiRequest');
  });
});

// At the route boundary with a scripted object: which transport the exchange
// discloses, what consent records, and that a transcript is frozen with the
// disclosure it was consented under.
describe('Cloudflare AI Gateway disclosure on participant routes', () => {
  const GATEWAY = {
    AI_TRANSPORT: 'cloudflare-gateway',
    CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    CF_AI_GATEWAY_ID: 'oi-unit-test',
    CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
  };
  const gatewayConsent = { status: 'accepted', consent: { ...acceptedConsent.consent, disclosedTransport: 'cloudflare-gateway' } };

  function useGateway(): void {
    for (const [name, value] of Object.entries(GATEWAY)) vi.stubEnv(name, value);
    const invocation: WorkerInvocation = {
      env: { ...CLOUDFLARE_ENV, ...GATEWAY, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue },
      identity: { kind: 'address', address: ADDRESS },
      source: 'fetch',
    };
    runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
  }

  it('records the gateway disclosure the page echoed, and refuses an echo of any other transport', async () => {
    useGateway();
    handlers.recordConsent = () => gatewayConsent;

    const stale = await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'direct' }));
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: 'DISCLOSURE_CHANGED' });
    expect(rpcMethods()).not.toContain('recordConsent');

    const accepted = await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'cloudflare-gateway' }));
    expect(accepted.status).toBe(200);
    expect(rpcInputs('recordConsent')).toEqual([expect.objectContaining({ disclosedTransport: 'cloudflare-gateway' })]);
  });

  it('a direct consent records no disclosure member (the direct record is unchanged)', async () => {
    handlers.recordConsent = () => acceptedConsent;
    expect((await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'direct' }))).status).toBe(200);
    expect(rpcInputs('recordConsent')[0]).not.toHaveProperty('disclosedTransport');
  });

  it('a direct installation accepts a page from before the transport echo (it could only have disclosed direct)', async () => {
    handlers.recordConsent = () => acceptedConsent;
    expect((await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID }))).status).toBe(200);
    expect(rpcInputs('recordConsent')[0]).not.toHaveProperty('disclosedTransport');
  });

  it('a gateway installation refuses a page from before the transport echo', async () => {
    useGateway();
    handlers.recordConsent = () => gatewayConsent;
    const stale = await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID }));
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: 'DISCLOSURE_CHANGED' });
    expect(rpcMethods()).not.toContain('recordConsent');
  });

  it('greeting and interview refuse an uncovered consent before admission and before any adapter', async () => {
    useGateway();
    for (const [call, path, body] of [[greetingPOST, '/api/greeting', {}], [interviewPOST, '/api/interview', interviewBody]] as const) {
      const response = await call(await participantRequest(path, body));
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: 'TRANSPORT_NOT_DISCLOSED' });
    }
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('a covered gateway consent reaches the adapter with the gateway route', async () => {
    useGateway();
    handlers.verifyConsent = () => gatewayConsent;
    const response = await greetingPOST(await participantRequest('/api/greeting', {}));
    expect(response.status).toBe(200);
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(providerFactory.mock.calls[0][1]).toMatchObject({ route: { transport: 'cloudflare-gateway', gatewayId: GATEWAY.CF_AI_GATEWAY_ID } });
  });

  it('save copies the verified disclosure to the record and the frozen input; only then does it enter the fingerprint', async () => {
    handlers.persistCompletedInterview = () => ({ status: 'created' });
    expect((await savePOST(await participantRequest('/api/interviews/save', saveBody()))).status).toBe(200);
    const [direct] = rpcInputs('persistCompletedInterview');
    expect(direct.interview).not.toHaveProperty('consentTransport');
    expect(direct.initialAnalysis).not.toHaveProperty('disclosedTransport');

    rpcCalls = [];
    handlers.verifyConsent = () => gatewayConsent;
    expect((await savePOST(await participantRequest('/api/interviews/save', saveBody()))).status).toBe(200);
    const [gateway] = rpcInputs('persistCompletedInterview');
    expect(gateway.interview).toMatchObject({ consentTransport: 'cloudflare-gateway' });
    expect(gateway.initialAnalysis).toMatchObject({ disclosedTransport: 'cloudflare-gateway' });
    // Same submission, different disclosure: a different submission identity.
    expect(gateway.fingerprint).not.toBe(direct.fingerprint);
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('the link exchange discloses the gateway on a gateway installation', async () => {
    useGateway();
    handlers.resolveParticipantLinkByCode = () => ({ status: 'found', link: linkRecord });
    const response = await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${LINK_CODE}`));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ valid: true, data: { aiTransport: 'cloudflare-gateway' } });
  });
});

describe('participant session re-check on every request', () => {
  // The signed session is only a claim: its link, study, revision and access
  // switch are re-read from the store before any consent, budget, provider or
  // persistence work.
  const cases: Array<[string, () => void, number, Record<string, unknown>]> = [
    ['a link the store no longer has', () => { handlers.getParticipantLink = () => ({ status: 'not-found' }); },
      403, { error: 'Participant link is no longer active.' }],
    ['a revoked link', () => { handlers.getParticipantLink = () => ({ status: 'revoked' }); },
      403, { error: 'Participant link is no longer active.' }],
    ['an expired link', () => { handlers.getParticipantLink = () => ({ status: 'expired' }); },
      403, { error: 'Participant link is no longer active.' }],
    ['a link that belongs to another study', () => {
      handlers.getParticipantLink = () => ({ status: 'found', link: { ...linkRecord, studyId: 'another-study' } });
    }, 403, { error: 'Participant link is no longer active.' }],
    ['a link issued for another revision', () => {
      handlers.getParticipantLink = () => ({ status: 'found', link: { ...linkRecord, studyRevision: REVISION - 1 } });
    }, 403, { error: 'Participant link is no longer active.' }],
    ['a link the store cannot read', () => { delete handlers.getParticipantLink; },
      503, { error: 'Unable to verify participant link.', retryable: true }],
    ['a study that no longer exists', () => { handlers.getStudy = () => ({ status: 'not-found' }); },
      403, { error: 'This study is no longer active.' }],
    ['a study the store cannot read', () => { delete handlers.getStudy; },
      503, { error: 'Unable to verify study status. Please try again later.', retryable: true }],
    ['a study with participant access paused', () => {
      const study = canonicalStudy();
      handlers.getStudy = () => ({ status: 'found', study: { ...study, config: { ...study.config, linksEnabled: false } } });
    }, 403, { error: 'Participant links have been disabled for this study.' }],
    ['a study saved without an explicit provider and model', () => {
      const study = canonicalStudy();
      delete study.config.aiProvider;
      delete study.config.aiModel;
      handlers.getStudy = () => ({ status: 'found', study });
    }, 409, { error: 'This study must be reviewed and saved by the researcher before participant access can continue.' }],
    ['a study whose revision moved on', () => {
      handlers.getStudy = () => ({ status: 'found', study: canonicalStudy({ revision: REVISION + 1 }) });
    }, 409, { error: 'This study link was replaced after the study changed.' }],
  ];

  it.each(cases)('%s refuses consent, greeting, interview and save before any work', async (_label, arrange, status, body) => {
    arrange();

    const responses = {
      consent: await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'direct' })),
      greeting: await greetingPOST(await participantRequest('/api/greeting', {})),
      interview: await interviewPOST(await participantRequest('/api/interview', interviewBody)),
      save: await savePOST(await participantRequest('/api/interviews/save', saveBody())),
    };

    for (const [route, response] of Object.entries(responses)) {
      expect(response.status, route).toBe(status);
      await expect(response.json(), route).resolves.toEqual(body);
    }
    expect(rpcMethods().every(method => method === 'getParticipantLink' || method === 'getStudy')).toBe(true);
    expect(providerFactory).not.toHaveBeenCalled();
  });
});

describe('server-recorded consent: storage failure, study assertion and preview', () => {
  it('a consent record the store cannot write is a retryable 503, never an acceptance', async () => {
    const response = await consentPOST(await participantRequest('/api/consent', { studyId: STUDY_ID, disclosedTransport: 'direct' }));

    expect(rpcMethods()).toContain('recordConsent');
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: 'Consent storage is temporarily unavailable. Please try again.',
      retryable: true,
    });
  });

  it('a body naming another study is refused before any consent record: the session names the study', async () => {
    handlers.recordConsent = () => acceptedConsent;

    const response = await consentPOST(await participantRequest('/api/consent', { studyId: 'another-study', disclosedTransport: 'direct' }));

    expect(response.status).toBe(403);
    expect(rpcMethods()).not.toContain('recordConsent');
  });

  it('researcher preview consent answers as a preview and writes no consent record', async () => {
    handlers.recordConsent = () => acceptedConsent;

    const response = await consentPOST(await researcherRequest(`${ORIGIN}/api/consent`, {
      method: 'POST',
      preview: true,
      body: JSON.stringify({ studyId: STUDY_ID }),
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, preview: true, acceptedAt: expect.any(Number) });
    expect(rpcMethods()).not.toContain('recordConsent');
    expect(rpcMethods()).not.toContain('verifyConsent');
  });
});

describe('what a save records comes from the server, never from the body', () => {
  beforeEach(() => {
    handlers.persistCompletedInterview = () => ({ status: 'created' });
  });

  async function save(body: unknown) {
    rpcCalls = [];
    const response = await savePOST(await participantRequest('/api/interviews/save', body));
    const [input] = rpcInputs('persistCompletedInterview');
    return { response, input, interview: input?.interview as Record<string, unknown> | undefined };
  }

  function studyWith(config: Partial<StoredStudy['config']>): void {
    const study = canonicalStudy();
    handlers.getStudy = () => ({ status: 'found', study: { ...study, config: { ...study.config, ...config } } });
  }

  it('body-asserted provenance, configuration, instructions, commitment, status and analysis never reach the record', async () => {
    const { response, input, interview } = await save({
      ...saveBody(),
      studyName: 'Untrusted study label',
      conductedByProvider: 'openai',
      conductedByModel: 'attacker/model',
      studyConfig: { aiModel: 'attacker/model' },
      collectionConfig: { name: 'Untrusted historical label' },
      conductedWithInstructions: 'Untrusted client instruction',
      providerCommitment: 'fixed',
      analysis: { status: 'succeeded', attempts: 9 },
      status: 'in-progress',
      completedAt: 1,
    });

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toEqual({ success: true, id: `session-${HANDLE}`, created: true });
    expect(JSON.stringify(json)).not.toMatch(/analysis/i);
    expect(interview).toMatchObject({
      studyName: 'Cloudflare participant study',
      collectionConfig: canonicalStudy().config,
      conductedByProvider: 'gemini',
      conductedByModel: STUDY_MODEL,
      synthesis: null,
      status: 'completed',
      analysis: { status: 'pending', attempts: 0, lastAttemptAt: expect.any(Number) },
    });
    expect(interview).not.toHaveProperty('conductedWithInstructions');
    expect(interview).not.toHaveProperty('providerCommitment');
    expect(interview!.completedAt).toBeGreaterThan(1);
    expect(JSON.stringify(input)).not.toContain('attacker/model');
    expect(JSON.stringify(input)).not.toContain('Untrusted');
    expect(JSON.stringify(input)).not.toContain('"openai"');
    expect(providerFactory).not.toHaveBeenCalled();
  });

  // A submitted synthesis in either shape must not gate whether the
  // transcript becomes durable; it is discarded.
  it.each([
    ['themes with evidenceRefs', { theme: 'Onboarding friction', frequency: 1, evidenceRefs: [{ quote: 'A synthetic answer.', turnIndex: 2 }] }],
    ['themes with a free-text evidence string', { theme: 'Onboarding friction', frequency: 1, evidence: 'The participant got stuck during onboarding.' }],
  ])('a submitted synthesis whose shape is %s is accepted and discarded', async (_label, theme) => {
    const { response, interview } = await save({
      ...saveBody(),
      synthesis: {
        statedPreferences: ['Clarity'],
        revealedPreferences: ['Needs guidance'],
        themes: [theme],
        contradictions: [],
        keyInsights: ['Onboarding needs a walkthrough.'],
        bottomLine: 'The participant struggled during onboarding.',
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, created: true });
    expect(interview).toMatchObject({ synthesis: null });
    expect(JSON.stringify(interview)).not.toContain('Onboarding friction');
  });

  it.each(['fixed', 'may-change'] as const)('records the study\'s %s provider commitment, whatever the body asserts', async (commitment) => {
    studyWith({ aiProviderCommitment: commitment });

    const { response, interview } = await save({
      ...saveBody(),
      providerCommitment: commitment === 'fixed' ? 'may-change' : 'fixed',
    });

    expect(response.status).toBe(200);
    expect(interview).toMatchObject({
      providerCommitment: commitment,
      conductedByProvider: 'gemini',
      conductedByModel: STUDY_MODEL,
    });
  });

  it('the interviewer instructions in force are recorded and are part of the submission identity', async () => {
    const body = { ...saveBody(), createdAt: 1_760_000_000_000, conductedWithInstructions: 'Untrusted client instruction' };
    const without = await save(body);
    expect(without.interview).not.toHaveProperty('conductedWithInstructions');

    studyWith({ interviewerInstructions: 'Ask one short question at a time.' });
    const withInstructions = await save(body);

    expect(withInstructions.response.status).toBe(200);
    expect(withInstructions.interview!.conductedWithInstructions).toBe('Ask one short question at a time.');
    expect(withInstructions.input.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(withInstructions.input.fingerprint).not.toBe(without.input.fingerprint);
  });

  it('a retry at a later time is the same submission: one fingerprint, a new server completion time', async () => {
    const body = { ...saveBody(), createdAt: 1_760_000_000_000 };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_760_000_100_000);
      const first = await save(body);
      vi.setSystemTime(1_760_000_200_000);
      handlers.persistCompletedInterview = () => ({ status: 'duplicate' });
      const second = await save(body);

      expect(first.response.status).toBe(200);
      await expect(second.response.json()).resolves.toMatchObject({ success: true, created: false, duplicate: true });
      expect(first.interview!.completedAt).toBe(1_760_000_100_000);
      expect(second.interview!.completedAt).toBe(1_760_000_200_000);
      expect(first.interview!.createdAt).toBe(1_760_000_000_000);
      expect(second.input.fingerprint).toBe(first.input.fingerprint);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a body naming another study is refused: the session names the study, and nothing persists', async () => {
    const { response, input } = await save({ ...saveBody(), studyId: 'another-study' });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Study ID mismatch - token is for a different study' });
    expect(input).toBeUndefined();
  });

  it('a save the store limits tells the browser when to retry', async () => {
    handlers.persistCompletedInterview = () => ({ status: 'rate-limited' });

    const { response } = await save(saveBody());

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('3600');
  });

  it('a researcher preview save answers as a preview and never persists, verifies consent or charges a save', async () => {
    const response = await savePOST(await researcherRequest(`${ORIGIN}/api/interviews/save`, {
      method: 'POST',
      preview: true,
      body: JSON.stringify(saveBody()),
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, id: 'browser-id', created: false, preview: true });
    expect(rpcMethods()).not.toContain('persistCompletedInterview');
    expect(rpcMethods()).not.toContain('verifyConsent');
  });
});

describe('preview synthesis is the researcher\'s alone, and logs counts only', () => {
  // Invented fixture content only.
  const PARTICIPANT_TURN = 'I kept the browser tab pinned all week so I would not lose the draft.';
  const previewHistory = [
    { id: 'm1', role: 'ai' as const, content: 'How did the week with the tool go?', timestamp: 1 },
    { id: 'm2', role: 'user' as const, content: PARTICIPANT_TURN, timestamp: 2 },
  ];

  function preview() {
    return researcherRequest(`${ORIGIN}/api/synthesis`, {
      method: 'POST',
      preview: true,
      body: JSON.stringify({ studyId: STUDY_ID, history: previewHistory, behaviorData, participantProfile: null }),
    }).then(synthesisPOST);
  }

  function synthesisWith(themes: unknown[]): void {
    provider.synthesizeInterview.mockResolvedValue({
      value: {
        statedPreferences: [],
        revealedPreferences: [],
        themes,
        contradictions: [],
        keyInsights: [],
        bottomLine: 'A bottom line.',
      },
      execution: { provider: 'gemini', requestedModel: STUDY_MODEL, model: `${STUDY_MODEL}-001` },
    });
  }

  function loggedLines(): string[] {
    return vi.mocked(console.error).mock.calls.map(([line]) => String(line));
  }

  function evidenceEvents(): Array<Record<string, unknown>> {
    return loggedLines()
      .filter(line => line.includes('synthesis.evidence'))
      .map(line => JSON.parse(line) as Record<string, unknown>);
  }

  it('a participant session is refused with 403 before any budget or provider use', async () => {
    const response = await synthesisPOST(await participantRequest('/api/synthesis', {
      studyId: STUDY_ID,
      history: previewHistory,
      behaviorData,
      participantProfile: null,
    }));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Interview analysis is generated by the researcher.' });
    expect(providerFactory).not.toHaveBeenCalled();
    expect(rpcMethods()).not.toContain('admitResearcherAiRequest');
    expect(rpcMethods()).not.toContain('admitParticipantRequest');
  });

  it('logs how many evidence references were offered and located, and nothing a participant said', async () => {
    synthesisWith([
      { theme: 'Persistence', frequency: 2, evidenceRefs: [{ quote: 'kept the browser tab pinned', turnIndex: 2 }] },
      {
        theme: 'Drift',
        frequency: 1,
        evidenceRefs: [
          { quote: 'a phrase the participant never said', turnIndex: 2 },
          { quote: 'anything at all', turnIndex: 9 },
        ],
      },
    ]);

    const response = await preview();

    expect(response.status).toBe(200);
    const events = evidenceEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'synthesis.evidence',
      route: '/api/synthesis',
      refsOffered: 3,
      refsLocated: 1,
      requestId: expect.any(String),
    });
    const logged = loggedLines().join('\n');
    expect(logged).not.toContain('browser tab');
    expect(logged).not.toContain('pinned');
    expect(logged).not.toContain('never said');
  });

  it('a synthesis with free-text evidence counts zero references and is returned as the provider gave it', async () => {
    synthesisWith([{ theme: 'Trust', evidence: 'Repeated concern about drift.', frequency: 1 }]);

    const response = await preview();

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ bottomLine: 'A bottom line.', themes: [{ theme: 'Trust' }] });
    expect(body).not.toHaveProperty('_receipt');
    expect(evidenceEvents()).toEqual([expect.objectContaining({ refsOffered: 0, refsLocated: 0 })]);
    expect(loggedLines().join('\n')).not.toContain('Repeated concern');
  });
});

describe('participant link management: who may list and revoke, and every revoke outcome', () => {
  const params = { params: Promise.resolve({ id: STUDY_ID }) };
  const linksUrl = `${ORIGIN}/api/studies/${STUDY_ID}/participant-links`;

  it('without a researcher session nothing is listed or revoked', async () => {
    handlers.listParticipantLinks = () => ({ status: 'ok', links: [], truncated: false });
    handlers.revokeParticipantLink = () => ({ status: 'revoked', revokedAt: 1 });

    const listed = await linksGET(new Request(linksUrl), params);
    const revoked = await linksDELETE(new Request(linksUrl, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkId: LINK_ID }),
    }), params);

    expect(listed.status).toBe(401);
    expect(revoked.status).toBe(401);
    expect(rpcCalls).toEqual([]);
  });

  it.each([
    ['does not exist', () => { handlers.getStudy = () => ({ status: 'not-found' }); }, 404, { error: 'Study not found' }],
    ['cannot be read', () => { delete handlers.getStudy; }, 503, { error: 'Study storage is temporarily unavailable.', retryable: true }],
  ] as const)('a study that %s is refused before its links are listed or revoked', async (_label, arrange, status, body) => {
    handlers.listParticipantLinks = () => ({ status: 'ok', links: [], truncated: false });
    handlers.revokeParticipantLink = () => ({ status: 'revoked', revokedAt: 1 });
    arrange();

    const listed = await linksGET(await researcherRequest(linksUrl, { method: 'GET' }), params);
    const revoked = await linksDELETE(
      await researcherRequest(linksUrl, { method: 'DELETE', body: JSON.stringify({ linkId: LINK_ID }) }),
      params,
    );

    for (const response of [listed, revoked]) {
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual(body);
    }
    expect(rpcMethods()).not.toContain('listParticipantLinks');
    expect(rpcMethods()).not.toContain('revokeParticipantLink');
  });

  it.each([
    [{ status: 'already-revoked' }, 200, { link: { id: LINK_ID, revoked: true } }],
    [{ status: 'not-found' }, 404, { error: 'Participant link not found' }],
    [{ status: 'owner-conflict' }, 403, { error: 'Participant link ownership does not match this account' }],
  ])('a revoke the store answers with %o is %i', async (outcome, status, body) => {
    handlers.revokeParticipantLink = () => outcome;

    const response = await linksDELETE(
      await researcherRequest(linksUrl, { method: 'DELETE', body: JSON.stringify({ linkId: LINK_ID }) }),
      params,
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual(body);
  });

  it('a revoke that names no well-formed link id never reaches the store', async () => {
    const response = await linksDELETE(
      await researcherRequest(linksUrl, { method: 'DELETE', body: JSON.stringify({ linkId: LINK_CODE }) }),
      params,
    );

    expect(response.status).toBe(400);
    expect(rpcMethods()).not.toContain('revokeParticipantLink');
  });
});
