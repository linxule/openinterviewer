// @vitest-environment node
//
// Aggregate synthesis (src/app/api/synthesis/aggregate/route.ts) and follow-up
// generation (src/app/api/studies/[id]/generate-followup/route.ts): which
// records reach the provider, how the model's citations become stored
// references, and what provenance a stored aggregate must carry before it is
// used again.
//
// Same harness as api.providerCommitment.cloudflare.test.ts: real
// configuration, readiness gate, researcher authentication, request context,
// researcher AI budget, provenance validation and Durable Object client (with
// its closed reply tables); only the WorkspaceStore object behind
// WORKSPACE_STORE is a scripted fake that records every RPC, and the provider
// factory is a spy. All quotes and transcripts are invented fixture content.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';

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

import { POST as aggregatePOST } from '@/app/api/synthesis/aggregate/route';
import { POST as followupPOST } from '@/app/api/studies/[id]/generate-followup/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { withRecordBackedEvidence } from '@/lib/evidence';
import { buildDatasetDescription } from '@/lib/exploration/dataset';
import { ProviderFailure } from '@/lib/providerErrors';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '@/lib/runtime/workerInvocation';
import type { StoredAggregateSynthesis, StoredInterview, StoredStudy, SynthesisResult } from '@/types';

const WORKSPACE_ID = 'ws_0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://openinterviewer.example.workers.dev';
const WORKER_ENV: Record<string, string> = {
  AI_TRANSPORT: 'direct',
  AI_PROVIDER: 'gemini',
  APP_BASE_URL: ORIGIN,
  ADMIN_PASSWORD: 'synthetic-admin-password-1',
  SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  OPERATOR_TOKEN: 'synthetic-operator-token-0123456789abcdefg',
  GEMINI_API_KEY: 'synthetic-gemini-provider-key',
  OPENROUTER_API_KEY: 'synthetic-openrouter-provider-key',
  WORKSPACE_ID,
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};

const STUDY_ID = 'study-cf-aggregate';
const REVISION = 3;
const MODEL = 'gemini-4-carbon';
const SERVED_MODEL = `${MODEL}-001`;

type RpcCall = { method: string; input: unknown };
type Handler = (input: never) => unknown;

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, Handler> = {};
let study: StoredStudy;
/** Every interview the object holds for the study, newest first. */
let interviews: StoredInterview[];
/** The aggregate the object holds for the study, if any. */
let storedAggregate: StoredAggregateSynthesis | null;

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
  for (const [name, value] of Object.entries(WORKER_ENV)) vi.stubEnv(name, value);
  const invocation: WorkerInvocation = {
    env: { ...WORKER_ENV, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue },
    identity: { kind: 'address', address: '203.0.113.34' },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

const ANSWER_A = 'I keep a short project note so I remember why I saved it.';
const ANSWER_B = 'I never write anything down about a document.';
const DRIFTED_QUOTE = 'This phrase never appears in any transcript.';
const QUESTION = 'How do you keep track of your work?';
const transcriptA = [
  { id: 'm-1', role: 'ai' as const, content: QUESTION, timestamp: 1 },
  { id: 'm-2', role: 'user' as const, content: ANSWER_A, timestamp: 2 },
];
const transcriptB = [
  { id: 'm-1', role: 'ai' as const, content: QUESTION, timestamp: 1 },
  { id: 'm-2', role: 'user' as const, content: ANSWER_B, timestamp: 2 },
];
// One located ref and one that names text no transcript holds.
const synthesisA: SynthesisResult = {
  statedPreferences: [], revealedPreferences: [],
  themes: [{
    theme: 'Context', frequency: 1,
    evidenceRefs: [
      { quote: 'short project note', turnIndex: 2 },
      { quote: DRIFTED_QUOTE, turnIndex: 2 },
    ],
  }],
  contradictions: [], keyInsights: [], bottomLine: 'A keeps a note.',
};
// The older free-text evidence shape, which passes through unchanged.
const synthesisB: SynthesisResult = {
  statedPreferences: [], revealedPreferences: [],
  themes: [{ theme: 'Context', evidence: 'Earlier synthesis for B.', frequency: 1 }],
  contradictions: [], keyInsights: [], bottomLine: 'B keeps nothing.',
};

function analyzed(id: string, extra: Partial<StoredInterview> = {}): StoredInterview {
  return makeStoredInterview({
    id,
    studyId: STUDY_ID,
    studyRevision: REVISION,
    transcript: id.endsWith('b') ? transcriptB : transcriptA,
    synthesis: id.endsWith('b') ? synthesisB : synthesisA,
    analysis: { status: 'complete', attempts: 1, lastAttemptAt: 1_760_000_200_000 },
    ...extra,
  });
}

const provider = {
  synthesizeAggregate: vi.fn(),
  generateFollowupStudy: vi.fn(),
};

function aggregateOutput(quoteRefs: Array<{ interviewIndex: number; turnIndex: number; quote: string }>) {
  return {
    value: {
      commonThemes: [{ theme: 'Context', frequency: 2, quoteRefs }],
      divergentViews: [], keyFindings: ['People differ in how they keep context.'], researchImplications: [],
      bottomLine: 'Both participants track context differently.',
    },
    execution: { provider: 'gemini', requestedModel: MODEL, model: SERVED_MODEL },
  };
}

/** A stored aggregate over the two current-revision interviews, with no explicit scope. */
function currentAggregate(extra: Partial<StoredAggregateSynthesis> = {}): StoredAggregateSynthesis {
  return {
    studyId: STUDY_ID,
    studyRevision: REVISION,
    interviewIds: ['interview-a', 'interview-b'],
    interviewCount: 2,
    aiProvider: 'gemini',
    requestedAiModel: MODEL,
    aiModel: SERVED_MODEL,
    commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ quote: 'short project note', turnIndex: 2, interviewId: 'interview-a' }] }],
    divergentViews: [],
    keyFindings: ['Trust matters'],
    researchImplications: ['Study ownership'],
    bottomLine: 'Trust shapes adoption.',
    generatedAt: 1_760_000_300_000,
    savedAt: 1_760_000_300_001,
    ...extra,
  };
}

function defaultHandlers(): Record<string, Handler> {
  return {
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study }),
    listInterviews: () => ({ status: 'ok', items: interviews, nextCursor: null, count: interviews.length }),
    // The object's page; the route keeps only this study's current-revision analyzed rows.
    readAggregateInputs: () => ({ status: 'ok', interviews, nextCursor: null, totalEligible: interviews.length }),
    getInterview: ((input: { interviewId: string }) => {
      const interview = interviews.find(candidate => candidate.id === input.interviewId);
      return interview ? { status: 'found', interview } : { status: 'not-found' };
    }) as Handler,
    getAggregate: () => (storedAggregate ? { status: 'found', aggregate: storedAggregate } : { status: 'not-found' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
    saveAggregate: () => 'saved',
  };
}

const rpcMethods = () => rpcCalls.map(call => call.method);
const savedAggregates = () => rpcCalls
  .filter(call => call.method === 'saveAggregate')
  .map(call => (call.input as { aggregate: StoredAggregateSynthesis }).aggregate);

async function researcherRequest(url: string, body?: unknown): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function aggregate(body: Record<string, unknown> = {}): Promise<Response> {
  return aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, { studyId: STUDY_ID, ...body }));
}

async function followup(body?: unknown): Promise<Response> {
  return followupPOST(
    await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/generate-followup`, body),
    { params: Promise.resolve({ id: STUDY_ID }) },
  );
}

/** Nothing paid and nothing written. */
function expectNoPaidCallOrWrite(): void {
  expect(rpcMethods()).not.toContain('admitResearcherAiRequest');
  expect(rpcMethods()).not.toContain('saveAggregate');
  expect(providerFactory).not.toHaveBeenCalled();
  expect(provider.synthesizeAggregate).not.toHaveBeenCalled();
  expect(provider.generateFollowupStudy).not.toHaveBeenCalled();
}

let logged: MockInstance<typeof console.error>;

beforeEach(() => {
  installRuntime();
  rpcCalls = [];
  cookieJar.clear();
  study = makeStoredStudy({
    id: STUDY_ID,
    config: makeStudyConfig({ id: STUDY_ID, name: 'Aggregate study', aiProvider: 'gemini', aiModel: MODEL }),
    revision: REVISION,
    interviewCount: 2,
  });
  interviews = [analyzed('interview-a'), analyzed('interview-b')];
  storedAggregate = currentAggregate();
  handlers = defaultHandlers();
  provider.synthesizeAggregate.mockResolvedValue(aggregateOutput([{ interviewIndex: 1, turnIndex: 2, quote: 'short project note' }]));
  provider.generateFollowupStudy.mockResolvedValue({
    value: { name: 'Follow-up', researchQuestion: 'What creates trust?', coreQuestions: ['When did trust change?'] },
    execution: { provider: 'gemini', requestedModel: MODEL, model: SERVED_MODEL },
  });
  providerFactory.mockReturnValue(provider);
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
});

describe('aggregate synthesis: what the provider is given and what is stored', () => {
  it('resolves claims to server-stamped ids, drops out-of-range positions, and saves the resolved record', async () => {
    provider.synthesizeAggregate.mockResolvedValue(aggregateOutput([
      { interviewIndex: 1, turnIndex: 2, quote: 'short project note' },
      { interviewIndex: 0, turnIndex: 2, quote: 'out of range low' },
      { interviewIndex: 3, turnIndex: 2, quote: 'one past the eligible count' },
      { interviewIndex: 1_000, turnIndex: 2, quote: 'wildly out of range' },
    ]));

    const response = await aggregate();
    expect(response.status).toBe(200);

    const body = await response.json();
    const quoteRefs = body.synthesis.commonThemes[0].quoteRefs;
    expect(quoteRefs).toEqual([{ quote: 'short project note', turnIndex: 2, interviewId: 'interview-a' }]);
    expect(body.synthesis.commonThemes[0].representativeQuotes).toBeUndefined();
    expect(body.synthesis).toMatchObject({
      studyId: STUDY_ID,
      studyRevision: REVISION,
      interviewIds: ['interview-a', 'interview-b'],
      interviewCount: 2,
      aiProvider: 'gemini',
      requestedAiModel: MODEL,
      aiModel: SERVED_MODEL,
    });

    // The stored record is the resolved one, and the response carries its save time.
    const [saved] = savedAggregates();
    expect(savedAggregates()).toHaveLength(1);
    expect(saved.commonThemes[0].quoteRefs).toEqual(quoteRefs);
    expect(Number.isSafeInteger(saved.savedAt)).toBe(true);
    expect(body.synthesis.savedAt).toBe(saved.savedAt);

    // The provider saw a record-backed catalogue: A's drifted ref dropped and
    // its surviving quote rewritten to the record's own characters; B's
    // free-text evidence passed through unchanged.
    const recordBackedA = withRecordBackedEvidence(synthesisA, transcriptA);
    expect(JSON.stringify(recordBackedA)).not.toContain(DRIFTED_QUOTE);
    expect(provider.synthesizeAggregate).toHaveBeenCalledWith(
      study.config,
      [recordBackedA, withRecordBackedEvidence(synthesisB, transcriptB)],
      2,
    );
    // Inputs came from the bounded current-revision pages, never the full collection.
    expect(rpcMethods()).not.toContain('listInterviews');
    expect(rpcCalls.find(call => call.method === 'readAggregateInputs')!.input).toMatchObject({
      studyId: STUDY_ID, studyRevision: REVISION, purpose: 'aggregate',
    });
  });

  it('resolves interviewIndex against eligible interviews only, whatever else a page carries', async () => {
    interviews = [
      analyzed('older-a', { studyRevision: REVISION - 1 }),
      analyzed('interview-a'),
      analyzed('unanalyzed-a', { synthesis: null }),
      analyzed('foreign-a', { studyId: 'another-study' }),
      analyzed('interview-b'),
    ];
    provider.synthesizeAggregate.mockResolvedValue(aggregateOutput([{ interviewIndex: 2, turnIndex: 2, quote: ANSWER_B }]));

    const response = await aggregate();
    expect(response.status).toBe(200);
    const body = await response.json();

    // Position 2 is the second eligible interview, not the second row of the page.
    expect(body.synthesis.interviewIds).toEqual(['interview-a', 'interview-b']);
    expect(body.synthesis.commonThemes[0].quoteRefs[0].interviewId).toBe('interview-b');
    expect(provider.synthesizeAggregate.mock.calls[0][2]).toBe(2);
  });

  it('emits counts-only telemetry: offered includes the dropped claim, located counts only the verified one', async () => {
    provider.synthesizeAggregate.mockResolvedValue(aggregateOutput([
      { interviewIndex: 1, turnIndex: 2, quote: 'short project note' },
      { interviewIndex: 1_000, turnIndex: 2, quote: 'wildly out of range' },
    ]));

    expect((await aggregate()).status).toBe(200);

    const evidenceLines = logged.mock.calls
      .map(call => String(call[0]))
      .filter(line => line.includes('synthesis.evidence'));
    expect(evidenceLines).toHaveLength(1);
    const event = JSON.parse(evidenceLines[0]);
    expect(event.route).toBe('/api/synthesis/aggregate');
    expect(event.refsOffered).toBe(2);
    expect(event.refsLocated).toBe(1);

    const allLogged = JSON.stringify(logged.mock.calls);
    expect(allLogged).not.toContain('short project note');
    expect(allLogged).not.toContain('wildly out of range');
    expect(allLogged).not.toContain(ANSWER_A);
    expect(allLogged).not.toContain(ANSWER_B);
  });

  it.each(['too-large', 'unavailable'] as const)('returns the paid result without savedAt when the write is %s', async (outcome) => {
    handlers.saveAggregate = () => outcome;

    const response = await aggregate();

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.synthesis.savedAt).toBeUndefined();
    expect(body.synthesis.studyId).toBe(STUDY_ID);
  });

  it('records OpenRouter requested, served and routed provenance from the execution', async () => {
    const openRouterModel = 'openai/gpt-6.1-sol';
    study = { ...study, config: { ...study.config, aiProvider: 'openrouter', aiModel: openRouterModel } };
    provider.synthesizeAggregate.mockResolvedValue({
      ...aggregateOutput([{ interviewIndex: 1, turnIndex: 2, quote: 'short project note' }]),
      execution: { provider: 'openrouter', requestedModel: openRouterModel, model: `${openRouterModel}-2026-08-01`, routedProvider: 'OpenAI' },
    });

    const response = await aggregate();

    expect(response.status).toBe(200);
    const provenance = {
      aiProvider: 'openrouter',
      requestedAiModel: openRouterModel,
      aiModel: `${openRouterModel}-2026-08-01`,
      routedProvider: 'OpenAI',
    };
    await expect(response.json()).resolves.toMatchObject({ synthesis: provenance });
    expect(savedAggregates()[0]).toMatchObject(provenance);
  });

  it('never stores or returns a result whose execution does not name a known requested model', async () => {
    provider.synthesizeAggregate.mockResolvedValue({
      ...aggregateOutput([{ interviewIndex: 1, turnIndex: 2, quote: 'short project note' }]),
      execution: { provider: 'gemini', requestedModel: 'not-a-catalogue-model', model: SERVED_MODEL },
    });

    const response = await aggregate();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to generate aggregate synthesis' });
    expect(rpcMethods()).not.toContain('saveAggregate');
  });

  it('returns a safe provider configuration error instead of an internal error', async () => {
    providerFactory.mockImplementationOnce(() => {
      throw new Error('missing key');
    });

    const response = await aggregate();

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: 'AI provider is not configured on the server.' });
    expect(rpcMethods()).not.toContain('saveAggregate');
  });
});

describe('aggregate synthesis over an explicit dataset selection', () => {
  it('aggregates the selected historical revision and stores its source manifest', async () => {
    interviews = [
      analyzed('historical-b', { studyRevision: 2 }),
      analyzed('historical-a', { studyRevision: 2 }),
      analyzed('current', { synthesis: null }),
    ];

    const response = await aggregate({ selection: { revisions: [2] } });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.synthesis).toMatchObject({
      studyRevision: REVISION,
      interviewIds: ['historical-a', 'historical-b'],
      scope: {
        studyId: STUDY_ID, selection: { revisions: [2] }, totalSaved: 3, selectedCount: 2, excludedCount: 1,
        sources: [
          { interviewId: 'historical-a', studyRevision: 2, contentHash: expect.any(String) },
          { interviewId: 'historical-b', studyRevision: 2, contentHash: expect.any(String) },
        ],
        sourceFingerprint: expect.any(String),
      },
    });
    expect(savedAggregates()[0].scope).toEqual(body.synthesis.scope);
    expect(provider.synthesizeAggregate.mock.calls[0][2]).toBe(2);
    // An explicit selection reads the study's records, not the current-revision pages.
    expect(rpcMethods()).not.toContain('readAggregateInputs');
  });

  it('refuses a selection with pending analysis instead of silently shrinking it', async () => {
    interviews = [
      analyzed('a', { studyRevision: 2 }),
      analyzed('b'),
      analyzed('pending', { studyRevision: 2, synthesis: null }),
      analyzed('failed-with-old-summary', {
        studyRevision: 2,
        analysis: { status: 'failed', attempts: 1, lastAttemptAt: 1, failureKind: 'provider' },
      }),
    ];

    const response = await aggregate({ selection: {} });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'DATASET_ANALYSIS_REQUIRED', selectedInterviewCount: 4, unanalyzedInterviewCount: 2,
    });
    expectNoPaidCallOrWrite();
  });

  it('refuses a selected interview the study does not hold before paying the provider', async () => {
    const response = await aggregate({ selection: { interviewIds: ['interview-a', 'other-study-record'] } });

    expect(response.status).toBe(400);
    expectNoPaidCallOrWrite();
  });

  it('refuses a malformed dataset predicate before the session or any read', async () => {
    const response = await aggregate({ selection: { filters: [{ fieldId: 'age', operator: 'guess', value: 'young' }] } });

    expect(response.status).toBe(400);
    expect(rpcCalls).toEqual([]);
    expectNoPaidCallOrWrite();
  });
});

describe('follow-up generation from the stored aggregate', () => {
  /** Stores an aggregate explicitly scoped to two interviews saved at an earlier revision. */
  async function scopeToHistoricalSources(): Promise<{ sources: StoredInterview[]; scoped: StoredAggregateSynthesis }> {
    const sources = [
      analyzed('interview-a', { studyRevision: 2 }),
      analyzed('interview-b', { studyRevision: 2 }),
    ];
    interviews = sources;
    const dataset = await buildDatasetDescription(STUDY_ID, sources, { revisions: [2] });
    if (dataset.status !== 'ok') throw new Error('invalid fixture dataset');
    const scoped = currentAggregate({ studyRevision: 2, scope: dataset.description.manifest });
    storedAggregate = scoped;
    return { sources, scoped };
  }

  it('sends the stored aggregate with its recorded provenance and returns the generation', async () => {
    const response = await followup();

    expect(response.status).toBe(200);
    expect(providerFactory.mock.calls[0][0]).toMatchObject({ id: STUDY_ID, aiProvider: 'gemini', aiModel: MODEL });
    expect(provider.generateFollowupStudy).toHaveBeenCalledWith(
      expect.objectContaining({ id: STUDY_ID }),
      expect.objectContaining({
        interviewIds: ['interview-a', 'interview-b'],
        studyRevision: REVISION,
        aiProvider: 'gemini',
        requestedAiModel: MODEL,
        aiModel: SERVED_MODEL,
        bottomLine: 'Trust shapes adoption.',
      }),
    );
    await expect(response.json()).resolves.toMatchObject({
      generation: { provider: 'gemini', requestedModel: MODEL, model: SERVED_MODEL },
      parentStudy: { id: STUDY_ID },
    });
    expect(rpcCalls.find(call => call.method === 'readAggregateInputs')!.input).toMatchObject({ purpose: 'follow-up' });
  });

  it('keeps the recorded provenance when the parent study names no provider of its own', async () => {
    const config = { ...study.config };
    delete config.aiProvider;
    delete config.aiModel;
    study = { ...study, config };

    const response = await followup();

    expect(response.status).toBe(200);
    expect(provider.generateFollowupStudy).toHaveBeenCalledWith(
      expect.objectContaining({ id: STUDY_ID }),
      expect.objectContaining({ aiProvider: 'gemini', requestedAiModel: MODEL, aiModel: SERVED_MODEL }),
    );
  });

  it('never reads browser-supplied content: a tampered body still uses the stored record', async () => {
    const response = await followup({ synthesis: { ...currentAggregate(), bottomLine: 'Fabricated finding.' } });

    expect(response.status).toBe(200);
    expect(provider.generateFollowupStudy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bottomLine: 'Trust shapes adoption.' }),
    );
  });

  it('copies device voice and the interviewer manner from the saved parent study', async () => {
    study = { ...study, config: { ...study.config, voiceInput: 'device', interviewerInstructions: 'Use everyday words.\nAsk one question.' } };
    const withManner = await (await followup()).json();
    expect(withManner.followUpConfig.voiceInput).toBe('device');
    expect(withManner.followUpConfig.interviewerInstructions).toBe('Use everyday words.\nAsk one question.');

    const plain = { ...study.config };
    delete plain.interviewerInstructions;
    study = { ...study, config: plain };
    const withoutManner = await (await followup()).json();
    expect(withoutManner.followUpConfig).not.toHaveProperty('interviewerInstructions');
  });

  it('keeps an explicitly scoped aggregate bound to its original sources after the study changed', async () => {
    const { scoped } = await scopeToHistoricalSources();

    const response = await followup();

    expect(response.status).toBe(200);
    expect(provider.generateFollowupStudy).toHaveBeenCalledWith(study.config, expect.objectContaining({
      studyRevision: 2, interviewIds: ['interview-a', 'interview-b'], scope: scoped.scope,
    }));
    // Exactly the recorded sources are read; nothing is re-selected.
    expect(rpcMethods().filter(method => method === 'getInterview')).toHaveLength(2);
    expect(rpcMethods()).not.toContain('readAggregateInputs');
    expect(rpcMethods()).not.toContain('listInterviews');
  });

  it('does not treat a later analysis retry as a change to the transcript', async () => {
    const { sources } = await scopeToHistoricalSources();
    sources[0].synthesis = null;

    const response = await followup();

    expect(response.status).toBe(200);
    expect(provider.generateFollowupStudy).toHaveBeenCalledOnce();
  });

  it('refuses a missing original source before budget and provider use', async () => {
    await scopeToHistoricalSources();
    handlers.getInterview = () => ({ status: 'not-found' });

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it('refuses a changed original transcript instead of reusing its earlier findings', async () => {
    const { sources } = await scopeToHistoricalSources();
    sources[0].transcript = [{ ...sources[0].transcript[0], content: 'A different source transcript.' }, sources[0].transcript[1]];

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it('does not downgrade a malformed explicit manifest to current-revision authority', async () => {
    const { scoped } = await scopeToHistoricalSources();
    storedAggregate = { ...scoped, studyRevision: REVISION, scope: { ...scoped.scope!, sourceFingerprint: '0'.repeat(64) } };

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it('rejects a stored aggregate carrying interviewIndex instead of interviewId', async () => {
    storedAggregate = currentAggregate({
      commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ quote: 'A trusted answer.', turnIndex: 2, interviewIndex: 1 } as never] }],
    });

    const response = await followup();

    expect(response.status).toBe(400);
    expectNoPaidCallOrWrite();
  });

  it('rejects a citation naming an interview outside the aggregate', async () => {
    storedAggregate = currentAggregate({
      commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ quote: 'A trusted answer.', turnIndex: 2, interviewId: 'interview-z' }] }],
    });

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it('rejects stale or invented interview provenance', async () => {
    interviews = [...interviews, analyzed('old', { studyRevision: REVISION - 1 })];
    storedAggregate = currentAggregate({
      interviewIds: ['interview-a', 'old'],
      commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ quote: 'short project note', turnIndex: 2, interviewId: 'interview-a' }] }],
    });

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it("does not accept another study's record as a current-revision source", async () => {
    interviews = [analyzed('interview-a'), analyzed('interview-b', { studyId: 'another-study' })];

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it('is 409 when no aggregate is stored and 503 retryable when it cannot be read', async () => {
    storedAggregate = null;
    expect((await followup()).status).toBe(409);

    handlers.getAggregate = () => ({ status: 'unavailable' });
    const unavailable = await followup();
    expect(unavailable.status).toBe(503);
    await expect(unavailable.json()).resolves.toMatchObject({ retryable: true });
    expectNoPaidCallOrWrite();
  });

  it('rejects an unscoped aggregate from an earlier study revision', async () => {
    storedAggregate = currentAggregate({ studyRevision: REVISION - 1 });

    const response = await followup();

    expect(response.status).toBe(409);
    expectNoPaidCallOrWrite();
  });

  it.each<[string, Partial<StoredAggregateSynthesis>]>([
    ['a requested model outside the catalogue', { requestedAiModel: 'not-a-catalogue-model' }],
    ['no served model', { aiModel: '' }],
    ['no requested model', { requestedAiModel: undefined }],
  ])('rejects a stored aggregate with %s as incomplete provenance', async (_label, provenance) => {
    storedAggregate = currentAggregate(provenance);

    const response = await followup();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'Stored analysis provenance is incomplete. Re-analyze this study.' });
    expectNoPaidCallOrWrite();
  });

  it('returns a safe provider configuration error instead of an internal error', async () => {
    providerFactory.mockImplementationOnce(() => {
      throw new Error('missing key');
    });

    const response = await followup();

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: 'AI provider is not configured on the server.' });
  });

  it('maps a provider failure without exposing provider details', async () => {
    provider.generateFollowupStudy.mockRejectedValueOnce(new ProviderFailure('rate-limited', 'secret upstream response'));

    const response = await followup();

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toEqual({
      error: 'The AI provider is receiving too many requests right now. Please try again shortly.',
      retryable: true,
    });
    expect(JSON.stringify(body)).not.toContain('secret upstream response');
  });
});
