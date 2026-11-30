// @vitest-environment node
//
// The consent notice's provider commitment, and consent's transport
// disclosure, on researcher calls over historical sources on the Cloudflare
// target (AGENTS.md: "An interview saved under a study whose consent notice
// promised a `fixed` provider commitment is sent only to the provider and
// model it records (`conductedByProvider`, `conductedByModel`)"; exploration
// and aggregates "Check every selected record's original provider commitment
// and transport before use.").
//
// Routes: aggregate synthesis over an explicit dataset selection
// (src/app/api/synthesis/aggregate/route.ts) and follow-up generation from a
// stored, explicitly scoped aggregate
// (src/app/api/studies/[id]/generate-followup/route.ts). Those are the paths
// that reach transcripts saved under an earlier study revision; the object
// refuses a current-revision record whose commitment differs from the
// study's own configuration, so the current-revision paths never meet one.
//
// Same harness as api.participant.cloudflare.test.ts: real configuration,
// readiness gate, researcher authentication, request context, researcher AI
// budget and Durable Object client (with its closed reply tables); only the
// WorkspaceStore object behind WORKSPACE_STORE is a scripted fake that
// records every RPC, and the provider factory is a spy.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';
import {
  AI_GATEWAY_ENV,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  cookieJar,
  installInvocation,
  ORIGIN,
  scriptedWorkspace,
  stubEnv,
  type RpcHandlers,
} from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

const providerFactory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/providers')>(),
  getInterviewProvider: providerFactory,
}));

import { POST as aggregatePOST } from '@/app/api/synthesis/aggregate/route';
import { POST as followupPOST } from '@/app/api/studies/[id]/generate-followup/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { buildDatasetDescription } from '@/lib/exploration/dataset';
import type { StoredAggregateSynthesis, StoredInterview, StoredStudy, StudyConfig } from '@/types';

const CLOUDFLARE_ENV = cloudflareEnv({ OPENAI_API_KEY: 'synthetic-openai-provider-key' });
const GATEWAY = AI_GATEWAY_ENV;

const STUDY_ID = 'study-cf-commitment';
const CURRENT_REVISION = 3;
const HISTORICAL_REVISION = 2;
// The study's provider and model now ...
const CURRENT_MODEL = 'gemini-4-carbon';
// ... and what an earlier revision's consent notice named.
const EARLIER_MODEL = 'gemini-3.8-flash';

const workspace = scriptedWorkspace();
const { namespace: workspaceNamespace, methods: rpcMethods } = workspace;
let study: StoredStudy;
let sources: StoredInterview[];

function installRuntime(extraEnv: Record<string, string> = {}): void {
  stubEnv({ ...CLOUDFLARE_ENV, ...extraEnv });
  installInvocation(
    { ...CLOUDFLARE_ENV, ...extraEnv, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue },
    { kind: 'address', address: '203.0.113.33' },
  );
}

function configAt(provider: StudyConfig['aiProvider'], model: string): StudyConfig {
  return makeStudyConfig({
    id: STUDY_ID,
    name: 'Cloudflare commitment study',
    aiProvider: provider,
    aiModel: model,
    aiProviderCommitment: 'fixed',
    createdAt: 1_760_000_000_000,
  });
}

const synthesis = {
  statedPreferences: ['Clear ownership'],
  revealedPreferences: ['Fast feedback'],
  themes: [{ theme: 'Trust', evidence: 'Repeated concern', frequency: 1 }],
  contradictions: [],
  keyInsights: ['Ownership matters'],
  bottomLine: 'Participants need clearer ownership.',
};

/**
 * An analyzed interview saved under the earlier revision, carrying what the
 * save route writes from that revision's configuration.
 */
function historical(id: string, conducted: { provider: StudyConfig['aiProvider']; model: string }, extra: Partial<StoredInterview> = {}): StoredInterview {
  const collectionConfig = configAt(conducted.provider, conducted.model);
  return makeStoredInterview({
    id,
    studyId: STUDY_ID,
    studyName: collectionConfig.name,
    studyRevision: HISTORICAL_REVISION,
    collectionConfig,
    transcript: [
      { id: 'm1', role: 'ai', content: 'What was onboarding like?', timestamp: 1 },
      { id: 'm2', role: 'user', content: `A synthetic answer from ${id}.`, timestamp: 2 },
    ],
    synthesis,
    analysis: { status: 'complete', attempts: 1, lastAttemptAt: 1_760_000_200_000 },
    conductedByProvider: conducted.provider,
    conductedByModel: conducted.model,
    providerCommitment: 'fixed',
    consentHash: 'c'.repeat(64),
    consentAcceptedAt: 1_760_000_100_000,
    ...extra,
  });
}

const matching = { provider: 'gemini', model: CURRENT_MODEL } as const;
const earlierModel = { provider: 'gemini', model: EARLIER_MODEL } as const;
const otherProvider = { provider: 'openai', model: 'gpt-6.1-sol' } as const;

const aggregateOutput = {
  commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ interviewIndex: 1, turnIndex: 1, quote: 'A synthetic answer' }] }],
  divergentViews: [],
  keyFindings: ['Trust is central'],
  researchImplications: ['Clarify ownership'],
  bottomLine: 'Trust and ownership shape adoption.',
};

const provider = {
  synthesizeAggregate: vi.fn(),
  generateFollowupStudy: vi.fn(),
};

/** The stored aggregate the follow-up route reads: scoped to the historical sources by their manifest. */
async function scopedAggregate(): Promise<StoredAggregateSynthesis> {
  const dataset = await buildDatasetDescription(STUDY_ID, sources, { revisions: [HISTORICAL_REVISION] });
  if (dataset.status !== 'ok') throw new Error('invalid fixture dataset');
  const interviewIds = dataset.description.manifest.sources.map(source => source.interviewId);
  return {
    studyId: STUDY_ID,
    studyRevision: HISTORICAL_REVISION,
    interviewIds,
    interviewCount: interviewIds.length,
    scope: dataset.description.manifest,
    aiProvider: 'gemini',
    requestedAiModel: EARLIER_MODEL,
    aiModel: `${EARLIER_MODEL}-001`,
    commonThemes: [{ theme: 'Trust', frequency: 2, quoteRefs: [{ quote: 'A synthetic answer', turnIndex: 1, interviewId: interviewIds[0] }] }],
    divergentViews: [],
    keyFindings: ['Trust is central'],
    researchImplications: ['Clarify ownership'],
    bottomLine: 'Trust and ownership shape adoption.',
    generatedAt: 1_760_000_300_000,
    savedAt: 1_760_000_300_001,
  };
}

function defaultHandlers(): RpcHandlers {
  return {
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study }),
    listInterviews: () => ({ status: 'ok', items: sources, nextCursor: null, count: sources.length }),
    getInterview: (input: { interviewId: string }) => {
      const interview = sources.find(source => source.id === input.interviewId);
      return interview ? { status: 'found', interview } : { status: 'not-found' };
    },
    getAggregate: async () => ({ status: 'found', aggregate: await scopedAggregate() }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
    saveAggregate: () => 'saved',
  };
}

async function researcherRequest(url: string, body?: unknown): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const routes = {
  aggregate: async () => aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, {
    studyId: STUDY_ID,
    selection: { revisions: [HISTORICAL_REVISION] },
  })),
  followup: async () => followupPOST(
    await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}/generate-followup`),
    { params: Promise.resolve({ id: STUDY_ID }) },
  ),
};
const routeNames = Object.keys(routes) as Array<keyof typeof routes>;
const providerCall = {
  aggregate: provider.synthesizeAggregate,
  followup: provider.generateFollowupStudy,
};

/** Nothing paid and nothing written: no budget charge, no provider, no aggregate write. */
function expectRefusedBeforeBudgetAndProvider(): void {
  expect(rpcMethods()).not.toContain('admitResearcherAiRequest');
  expect(rpcMethods()).not.toContain('saveAggregate');
  expect(providerFactory).not.toHaveBeenCalled();
  expect(provider.synthesizeAggregate).not.toHaveBeenCalled();
  expect(provider.generateFollowupStudy).not.toHaveBeenCalled();
}

beforeEach(() => {
  installRuntime();
  cookieJar.clear();
  study = makeStoredStudy({
    id: STUDY_ID,
    config: configAt('gemini', CURRENT_MODEL),
    revision: CURRENT_REVISION,
    interviewCount: 2,
  });
  sources = [historical('interview-a', matching), historical('interview-b', matching)];
  workspace.reset(defaultHandlers());
  provider.synthesizeAggregate.mockResolvedValue({
    value: aggregateOutput,
    execution: { provider: 'gemini', requestedModel: CURRENT_MODEL, model: `${CURRENT_MODEL}-001` },
  });
  provider.generateFollowupStudy.mockResolvedValue({
    value: { name: 'Follow-up', researchQuestion: 'What creates trust?', coreQuestions: ['Why?'] },
    execution: { provider: 'gemini', requestedModel: CURRENT_MODEL, model: `${CURRENT_MODEL}-001` },
  });
  providerFactory.mockReturnValue(provider);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

describe('a fixed provider commitment on a historical source refuses the call before budget and provider', () => {
  it.each(routeNames)('%s: every source matches the current provider and model, so the provider runs once', async (route) => {
    const response = await routes[route]();

    expect(response.status).toBe(200);
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(providerFactory.mock.calls[0][0]).toMatchObject({ aiProvider: 'gemini', aiModel: CURRENT_MODEL });
    expect(providerCall[route]).toHaveBeenCalledOnce();
    // The budget is charged once, before the provider.
    expect(rpcMethods().filter(method => method === 'admitResearcherAiRequest')).toHaveLength(1);
  });

  it.each(routeNames.flatMap(route => [
    [route, 'an earlier model of the same provider', earlierModel],
    [route, 'another provider', otherProvider],
  ] as const))('%s: a source committed to %s is 409 PROVIDER_NOT_DISCLOSED', async (route, _label, conducted) => {
    sources = [historical('interview-a', matching), historical('interview-b', conducted)];

    const response = await routes[route]();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'PROVIDER_NOT_DISCLOSED' });
    expectRefusedBeforeBudgetAndProvider();
  });

  it.each(routeNames)('%s: a fixed source missing its recorded model is refused, never treated as uncommitted', async (route) => {
    const incomplete = historical('interview-b', matching);
    delete incomplete.conductedByModel;
    sources = [historical('interview-a', matching), incomplete];

    const response = await routes[route]();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'PROVIDER_NOT_DISCLOSED' });
    expectRefusedBeforeBudgetAndProvider();
  });

  it.each(routeNames)('%s: a source whose notice said the provider may change, and a record from before commitments, both run', async (route) => {
    const legacy = historical('interview-b', earlierModel);
    delete legacy.providerCommitment;
    sources = [historical('interview-a', earlierModel, { providerCommitment: 'may-change' }), legacy];

    const response = await routes[route]();

    expect(response.status).toBe(200);
    expect(providerCall[route]).toHaveBeenCalledOnce();
  });
});

describe('the transport disclosed at consent must cover the current transport', () => {
  it.each(routeNames)('%s: on the AI Gateway, a source consented under direct transport is 409 TRANSPORT_NOT_DISCLOSED', async (route) => {
    installRuntime(GATEWAY);
    sources = [
      historical('interview-a', matching, { consentTransport: 'cloudflare-gateway' }),
      historical('interview-b', matching),
    ];

    const response = await routes[route]();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'TRANSPORT_NOT_DISCLOSED', uncoveredInterviewCount: 1 });
    expectRefusedBeforeBudgetAndProvider();
  });

  it.each(routeNames)('%s: on the AI Gateway, sources all consented to the gateway run once, through the gateway route', async (route) => {
    installRuntime(GATEWAY);
    sources = [
      historical('interview-a', matching, { consentTransport: 'cloudflare-gateway' }),
      historical('interview-b', matching, { consentTransport: 'cloudflare-gateway' }),
    ];

    const response = await routes[route]();

    expect(response.status).toBe(200);
    expect(providerFactory).toHaveBeenCalledOnce();
    expect(providerFactory.mock.calls[0][1]).toMatchObject({ route: { transport: 'cloudflare-gateway', gatewayId: GATEWAY.CF_AI_GATEWAY_ID } });
    expect(providerCall[route]).toHaveBeenCalledOnce();
  });

  it.each(routeNames)('%s: direct transport covers every disclosure', async (route) => {
    sources = [
      historical('interview-a', matching, { consentTransport: 'cloudflare-gateway' }),
      historical('interview-b', matching),
    ];

    const response = await routes[route]();

    expect(response.status).toBe(200);
    expect(providerCall[route]).toHaveBeenCalledOnce();
  });

  it.each(routeNames)('%s: a fixed commitment is still enforced on the gateway when the transport is covered', async (route) => {
    installRuntime(GATEWAY);
    sources = [
      historical('interview-a', matching, { consentTransport: 'cloudflare-gateway' }),
      historical('interview-b', earlierModel, { consentTransport: 'cloudflare-gateway' }),
    ];

    const response = await routes[route]();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'PROVIDER_NOT_DISCLOSED' });
    expectRefusedBeforeBudgetAndProvider();
  });
});
