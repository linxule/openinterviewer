// @vitest-environment node
//
// Durable analysis API v2 at the route boundary on the Cloudflare target.
// Real configuration, readiness gate, researcher session verification,
// researcher context and Durable Object client; only the WorkspaceStore
// object behind the WORKSPACE_STORE binding is a scripted fake that records
// every RPC. The object's own receipt/generation semantics are exercised
// against real SQLite in tests/workers/analysis.test.ts.

import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredStudy, makeStudyConfig } from '../fixtures/models';
import {
  AI_GATEWAY_ENV,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  cookieJar,
  installInvocation as installWorkerInvocation,
  OPENAI_PROVIDER,
  scriptedWorkspace,
  stubEnv,
  WORKSPACE_ID,
} from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

import { GET, POST } from '@/app/api/interviews/[id]/analyze/route';
import { createParticipantSessionToken, createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import type { AcceptAnalysisRetryInput } from '@/lib/storage/analysisProtocol';
import { analysisRequestFingerprint, analysisRequestKeyDigest } from '@/lib/storage/durableObject';
import { RESEARCHER_AI_POLICY } from '@/lib/researcherAiBudget';
import type { StoredStudy } from '@/types';

const CLOUDFLARE_ENV = cloudflareEnv(OPENAI_PROVIDER);

const STUDY_ID = 'study-durable-a';
const INTERVIEW_ID = 'session-3f0c9a52-7c1e-4b8e-9a51-1d2e3f4a5b6c';
const KEY = '6f1d8a8e-2d7c-4c1e-9d55-3a2f5b6c7d8e';
const OTHER_KEY = '0b7e4c2a-9f13-4d6e-8a21-5c4b3a2f1e0d';

// Every RPC the route makes is recorded; an unscripted one throws, which the
// client maps to unavailable, and tests assert on the recorded list.
const workspace = scriptedWorkspace();
const { calls: rpcCalls, handlers, namespace: workspaceNamespace } = workspace;

function installInvocation(bindings: Record<string, unknown>): void {
  installWorkerInvocation({ ...CLOUDFLARE_ENV, ...bindings }, { kind: 'address', address: '203.0.113.7' });
}

function canonicalStudy(overrides: Partial<StoredStudy> = {}): StoredStudy {
  const config = makeStudyConfig({
    id: STUDY_ID,
    name: 'Durable analysis study',
    aiProvider: 'openai',
    aiModel: DEFAULT_MODEL_BY_PROVIDER.openai,
    createdAt: 1_760_000_000_000,
  });
  return makeStoredStudy({ id: STUDY_ID, config, revision: 3, ...overrides });
}

async function signIn(): Promise<void> {
  cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());
}

function analyzeUrl(studyId = STUDY_ID, interviewId = INTERVIEW_ID): string {
  return `https://openinterviewer.example.workers.dev/api/interviews/${interviewId}/analyze?studyId=${studyId}`;
}

function post(options: {
  headers?: Record<string, string | undefined>;
  body?: string;
  studyId?: string;
  interviewId?: string;
} = {}) {
  const headers: Record<string, string> = {};
  const session = cookieJar.get(SESSION_COOKIE_NAME);
  const merged: Record<string, string | undefined> = {
    ...(session ? { Cookie: `${SESSION_COOKIE_NAME}=${session}` } : {}),
    'Idempotency-Key': KEY,
    'Content-Type': 'application/json',
    ...options.headers,
  };
  for (const [name, value] of Object.entries(merged)) if (value !== undefined) headers[name] = value;
  const interviewId = options.interviewId ?? INTERVIEW_ID;
  return POST(
    new Request(analyzeUrl(options.studyId, interviewId), {
      method: 'POST',
      headers,
      body: options.body ?? JSON.stringify({ expectedGeneration: 1 }),
    }),
    { params: Promise.resolve({ id: interviewId }) },
  );
}

function get(studyId = STUDY_ID, interviewId = INTERVIEW_ID) {
  return GET(new Request(analyzeUrl(studyId, interviewId)), { params: Promise.resolve({ id: interviewId }) });
}

const methods = workspace.methods;
const acceptInputs = () =>
  rpcCalls.filter((call) => call.method === 'acceptAnalysisRetry').map((call) => call.input as AcceptAnalysisRetryInput);

beforeEach(async () => {
  stubEnv({ ...CLOUDFLARE_ENV, NODE_ENV: undefined });
  installInvocation({ WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue });
  cookieJar.clear();
  workspace.reset({
    getStudy: () => ({ status: 'found', study: canonicalStudy() }),
  });
  await signIn();
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

describe('POST /api/interviews/[id]/analyze on Cloudflare — admission order', () => {
  it('a not-ready deployment refuses before authentication or any workspace call', async () => {
    installInvocation({ WORKSPACE_STORE: workspaceNamespace });
    cookieJar.clear();

    const response = await post();

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ code: 'DEPLOYMENT_NOT_READY', retryable: false });
    expect(rpcCalls).toEqual([]);
  });

  it('an anonymous request is 401 before any workspace call', async () => {
    cookieJar.clear();

    const response = await post();

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(rpcCalls).toEqual([]);
  });

  it('a participant cookie or participant token never authorizes analysis (POST and GET)', async () => {
    const participantToken = await createParticipantSessionToken({
      id: 'a'.repeat(64),
      studyId: STUDY_ID,
      studyRevision: 3,
      expiresAt: null,
    });
    cookieJar.clear();
    cookieJar.set('participant-session', participantToken);
    expect((await post()).status).toBe(401);
    expect((await get()).status).toBe(401);

    // Presented where the researcher session belongs: wrong audience and type.
    cookieJar.set(SESSION_COOKIE_NAME, participantToken);
    expect((await post()).status).toBe(401);
    expect((await get()).status).toBe(401);
    expect(rpcCalls).toEqual([]);
  });

  it.each<[string, { headers?: Record<string, string | undefined>; body?: string }, number]>([
    ['a missing Idempotency-Key', { headers: { 'Idempotency-Key': undefined } }, 400],
    ['a non-UUID Idempotency-Key', { headers: { 'Idempotency-Key': 'retry-1' } }, 400],
    ['a non-JSON content type', { headers: { 'Content-Type': 'text/plain' } }, 400],
    ['an unparseable body', { body: '{"expectedGeneration":' }, 400],
    ['an unknown body field', { body: JSON.stringify({ expectedGeneration: 1, aiModel: 'other-model' }) }, 400],
    ['a workspace selector in the body', { body: JSON.stringify({ expectedGeneration: 1, workspaceId: 'ws_x' }) }, 400],
    ['a missing generation', { body: JSON.stringify({}) }, 400],
    ['a negative generation', { body: JSON.stringify({ expectedGeneration: -1 }) }, 400],
    ['a fractional generation', { body: JSON.stringify({ expectedGeneration: 1.5 }) }, 400],
    ['a string generation', { body: JSON.stringify({ expectedGeneration: '1' }) }, 400],
    ['an unsafe generation', { body: '{"expectedGeneration":9007199254740993}' }, 400],
    ['an array body', { body: JSON.stringify([1]) }, 400],
    ['an oversized body', { body: JSON.stringify({ expectedGeneration: 1, pad: 'x'.repeat(512) }) }, 413],
  ])('%s is refused before any workspace call', async (_label, request, status) => {
    const response = await post(request);

    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(rpcCalls).toEqual([]);
  });

  it('malformed study or interview identifiers are 400 without a workspace call', async () => {
    expect((await post({ studyId: 'not a study!' })).status).toBe(400);
    expect((await post({ interviewId: 'bad id!' })).status).toBe(400);
    expect(rpcCalls).toEqual([]);
  });
});

describe('POST /api/interviews/[id]/analyze on Cloudflare — acceptance', () => {
  it('accepts with 202 and freezes the canonical study config, revision, provider and explicit model', async () => {
    handlers.acceptAnalysisRetry = () => ({
      status: 'accepted',
      // Fields outside the closed projection must never reach the response.
      body: { status: 'pending', generation: 2, phase: 'queued', pollAfterMs: 2000, jobId: 'job-secret', claimNonce: 'nonce' },
    });

    const response = await post();

    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'pending', generation: 2, phase: 'queued', pollAfterMs: 2000 });
    expect(methods()).toEqual(['getStudy', 'acceptAnalysisRetry']);

    const study = canonicalStudy();
    const [input] = acceptInputs();
    expect(input).toMatchObject({
      studyId: STUDY_ID,
      interviewId: INTERVIEW_ID,
      expectedGeneration: 1,
      input: {
        inputSchemaVersion: 1,
        studyConfig: study.config,
        studyRevision: 3,
        requestedProvider: 'openai',
        requestedModel: DEFAULT_MODEL_BY_PROVIDER.openai,
      },
    });
    // only a digest scoped to workspace, study and interview reaches storage.
    expect(input.requestKeyDigest).toBe(await analysisRequestKeyDigest({
      workspaceId: WORKSPACE_ID,
      studyId: STUDY_ID,
      interviewId: INTERVIEW_ID,
      rawIdempotencyKey: KEY,
    }));
    expect(input.requestFingerprint).toBe(await analysisRequestFingerprint(1));
    expect(JSON.stringify(rpcCalls)).not.toContain(KEY);
  });

  it('accepts a retry for a study whose stored model this release does not list, freezing that model', async () => {
    handlers.acceptAnalysisRetry = () => ({ status: 'accepted', body: { status: 'pending', generation: 2, phase: 'queued', pollAfterMs: 2000 } });
    const study = canonicalStudy();
    handlers.getStudy = () => ({ status: 'found', study: { ...study, config: { ...study.config, aiModel: 'gpt-5.6-sol' } } });

    const response = await post();

    expect(response.status).toBe(202);
    expect(acceptInputs()[0].input).toMatchObject({ requestedProvider: 'openai', requestedModel: 'gpt-5.6-sol' });
  });

  it('replaying the same key and body reuses its receipt; the same key with another generation conflicts', async () => {
    // A minimal receipt model of the object (the real one is in cloudflare/workspace/analysis.ts).
    const receipts = new Map<string, { fingerprint: string; generation: number }>();
    let allocations = 0;
    handlers.acceptAnalysisRetry = (input: AcceptAnalysisRetryInput) => {
      const receipt = receipts.get(input.requestKeyDigest);
      if (receipt) {
        return receipt.fingerprint === input.requestFingerprint
          ? { status: 'accepted', body: { status: 'pending', generation: receipt.generation, phase: 'running', pollAfterMs: 2000 } }
          : { status: 'key-conflict' };
      }
      allocations += 1;
      const generation = input.expectedGeneration + 1;
      receipts.set(input.requestKeyDigest, { fingerprint: input.requestFingerprint, generation });
      return { status: 'accepted', body: { status: 'pending', generation, phase: 'queued', pollAfterMs: 2000 } };
    };

    const first = await post();
    const replay = await post();
    expect(first.status).toBe(202);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ status: 'pending', generation: 2, phase: 'running', pollAfterMs: 2000 });
    expect(allocations).toBe(1);
    const [a, b] = acceptInputs();
    expect(b.requestKeyDigest).toBe(a.requestKeyDigest);
    expect(b.requestFingerprint).toBe(a.requestFingerprint);

    const conflict = await post({ body: JSON.stringify({ expectedGeneration: 0 }) });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'ANALYSIS_REQUEST_KEY_CONFLICT' });
    expect(allocations).toBe(1);

    // Another key is another intentional action with its own digest.
    await post({ headers: { 'Idempotency-Key': OTHER_KEY } });
    expect(acceptInputs()[3].requestKeyDigest).not.toBe(a.requestKeyDigest);
  });

  it.each<[string, unknown, number, Record<string, unknown>]>([
    ['existing active work', { status: 'existing', body: { status: 'pending', generation: 4, phase: 'running' } }, 202,
      { status: 'pending', generation: 4, phase: 'running', pollAfterMs: 2000 }],
    ['a completed interview', { status: 'already-complete', body: { status: 'already-complete', generation: 1 } }, 200,
      { status: 'already-complete', generation: 1 }],
    ['a replay whose generation finished', { status: 'accepted', body: { status: 'failed', generation: 2, failureKind: 'timeout', recoveryRequired: true } }, 200,
      { status: 'failed', generation: 2, failureKind: 'timeout', recoveryRequired: true }],
    ['a mismatched terminal generation', { status: 'state-changed' }, 409, { code: 'ANALYSIS_STATE_CHANGED' }],
    ['a foreign or missing interview', { status: 'not-found' }, 404, { error: 'Interview not found' }],
    ['a transport the interview\'s consent does not cover', { status: 'transport-not-disclosed' }, 409,
      { code: 'TRANSPORT_NOT_DISCLOSED', uncoveredInterviewCount: 1 }],
    ['a provider or model the interview\'s fixed commitment does not cover', { status: 'provider-not-disclosed' }, 409,
      { code: 'PROVIDER_NOT_DISCLOSED' }],
    ['a maintenance hold', { status: 'held', reason: 'maintenance' }, 503, { retryable: true, reason: 'maintenance' }],
    ['a recovery-epoch hold', { status: 'held', reason: 'recovery-epoch-mismatch' }, 503,
      { retryable: true, reason: 'workspace-unavailable' }],
    ['an uninitialized workspace', { status: 'held', reason: 'workspace-uninitialized' }, 503,
      { retryable: true, reason: 'workspace-unavailable' }],
    ['a corrupt record', { status: 'corrupt' }, 503, { retryable: true }],
    ['an unknown allocation commit', { status: 'unavailable' }, 503, { retryable: true }],
    ['a reply outside the contract', { status: 'accepted', body: { status: 'pending', generation: 0, phase: 'not-scheduled' } }, 503,
      { retryable: true }],
  ])('maps %s', async (_label, outcome, status, body) => {
    handlers.acceptAnalysisRetry = () => outcome;

    const response = await post();

    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const json = await response.json();
    expect(json).toMatchObject(body);
    if (status === 202 || status === 200) expect(json).toEqual(body);
    expect(JSON.stringify(json)).not.toMatch(/epoch|uninitialized|corrupt/);
  });

  it('states the transport the request would use (only for the gateway), never a disclosure of its own', async () => {
    handlers.acceptAnalysisRetry = () => ({ status: 'accepted', body: { status: 'pending', generation: 2, phase: 'queued', pollAfterMs: 2000 } });
    expect((await post()).status).toBe(202);
    const gateway = AI_GATEWAY_ENV;
    for (const [name, value] of Object.entries(gateway)) process.env[name] = value;
    try {
      installInvocation({ ...gateway, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue });
      expect((await post({ headers: { 'Idempotency-Key': OTHER_KEY } })).status).toBe(202);
    } finally {
      for (const name of Object.keys(gateway)) delete process.env[name];
      process.env.AI_TRANSPORT = 'direct';
    }
    const [direct, viaGateway] = acceptInputs();
    expect(direct).not.toHaveProperty('transport');
    expect(viaGateway).toMatchObject({ transport: 'cloudflare-gateway' });
    for (const input of [direct, viaGateway]) expect(input.input).not.toHaveProperty('disclosedTransport');
    expect(JSON.stringify(rpcCalls)).not.toContain(gateway.CF_AI_GATEWAY_TOKEN);
  });

  it('a thrown allocation RPC is 503 retryable, never success or failure', async () => {
    handlers.acceptAnalysisRetry = () => {
      throw new Error('connection reset after commit');
    };

    const response = await post();

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ retryable: true });
    expect(JSON.stringify(body)).not.toContain('connection reset');
  });

  it('a missing study is 404 and a study without a valid explicit model is 503, both without allocation', async () => {
    handlers.acceptAnalysisRetry = () => ({ status: 'accepted', body: { status: 'pending', generation: 1, phase: 'queued' } });

    handlers.getStudy = () => ({ status: 'not-found' });
    expect((await post()).status).toBe(404);

    const unreviewed = canonicalStudy();
    delete (unreviewed.config as { aiModel?: string }).aiModel;
    handlers.getStudy = () => ({ status: 'found', study: unreviewed });
    const malformed = await post();
    expect(malformed.status).toBe(503);
    expect(malformed.headers.get('cache-control')).toBe('no-store');

    handlers.getStudy = () => ({ status: 'unavailable' });
    expect((await post()).status).toBe(503);

    expect(methods()).not.toContain('acceptAnalysisRetry');
  });
});

describe('POST /api/interviews/[id]/analyze on Cloudflare — researcher AI budget', () => {
  const hmac = (text: string) => createHmac('sha256', CLOUDFLARE_ENV.RATE_LIMIT_SALT).update(text).digest('hex');
  const accepted = () => ({ status: 'accepted', body: { status: 'pending', generation: 2, phase: 'queued', pollAfterMs: 2000 } });

  it('the retry carries salted session and workspace analysis counters for the object to charge at allocation', async () => {
    handlers.acceptAnalysisRetry = accepted;

    expect((await post()).status).toBe(202);

    const [input] = acceptInputs();
    const policy = RESEARCHER_AI_POLICY.analysis;
    expect(input.budget).toHaveLength(2);
    expect(input.budget?.[0]).toMatchObject(policy.session);
    expect(input.budget?.[0].key).toMatch(/^[a-f0-9]{64}$/);
    expect(input.budget?.[1]).toEqual({
      key: hmac(`researcher-ai:analysis:researcher:${policy.researcher.windowSeconds}:workspace`),
      ...policy.researcher,
    });
    expect(JSON.stringify(rpcCalls)).not.toContain('researcher-ai:');
    // No separate admission RPC: charging is part of the allocation transaction.
    expect(methods()).toEqual(['getStudy', 'acceptAnalysisRetry']);
  });

  it('a limited allocation is 429 with Retry-After, uncacheable, and allocates nothing', async () => {
    handlers.acceptAnalysisRetry = () => ({ status: 'limited', retryAfterSeconds: 1_800 });

    const response = await post();

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('1800');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: 'Too many AI requests from this workspace. Please wait before trying again.',
      retryable: true,
    });
  });

  it('a request whose own cookie is not a verified researcher session never reaches allocation', async () => {
    handlers.acceptAnalysisRetry = accepted;

    const response = await post({ headers: { Cookie: `${SESSION_COOKIE_NAME}=forged` } });

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ retryable: true });
    expect(methods()).not.toContain('acceptAnalysisRetry');
  });
});

describe('GET /api/interviews/[id]/analyze on Cloudflare', () => {
  it.each<[string, unknown, Record<string, unknown>]>([
    ['queued work', { status: 'pending', generation: 1, phase: 'queued', pollAfterMs: 2000, jobId: 'job-secret' },
      { status: 'pending', generation: 1, phase: 'queued', pollAfterMs: 2000 }],
    ['running work', { status: 'pending', generation: 2, phase: 'running', claimToken: 'x', recoveryEpoch: 'ep_x' },
      { status: 'pending', generation: 2, phase: 'running', pollAfterMs: 2000 }],
    ['an eligible legacy interview', { status: 'pending', generation: 0, phase: 'not-scheduled' },
      { status: 'pending', generation: 0, phase: 'not-scheduled' }],
    ['an attached result', { status: 'complete', generation: 3, synthesis: { bottomLine: 'secret' } },
      { status: 'complete', generation: 3 }],
    ['a recorded failure', { status: 'failed', generation: 2, failureKind: 'provider', recoveryRequired: false, error: 'sdk text' },
      { status: 'failed', generation: 2, failureKind: 'provider', recoveryRequired: false }],
  ])('returns the closed projection for %s, read-only and uncached', async (_label, body, expected) => {
    handlers.readAnalysisStatus = () => ({ status: 'ok', body });

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(expected);
    expect(methods()).toEqual(['readAnalysisStatus']);
    expect(rpcCalls[0].input).toEqual({ studyId: STUDY_ID, interviewId: INTERVIEW_ID });
  });

  it.each<[string, unknown, number]>([
    ['a foreign or missing interview', { status: 'not-found' }, 404],
    ['a corrupt record', { status: 'corrupt' }, 503],
    ['unavailable storage', { status: 'unavailable' }, 503],
    ['a malformed projection', { status: 'ok', body: { status: 'already-complete', generation: 1 } }, 503],
  ])('maps %s without any mutation', async (_label, outcome, status) => {
    handlers.readAnalysisStatus = () => outcome;

    const response = await get();

    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(methods()).toEqual(['readAnalysisStatus']);
  });

  it('a status read needs no version header, key or body, and an anonymous read is 401', async () => {
    handlers.readAnalysisStatus = () => ({ status: 'ok', body: { status: 'complete', generation: 1 } });
    expect((await get()).status).toBe(200);

    cookieJar.clear();
    const anonymous = await get();
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('cache-control')).toBe('no-store');
    expect(methods()).toEqual(['readAnalysisStatus']);
  });
});
