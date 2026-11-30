// Researcher paid routes and collection routes against the real WorkspaceStore
// object. Every RPC crosses the real durable
// client into the production object on local SQLite. Only the provider
// factory and the researcher's cookie store are doubles; no provider request
// is ever made. A forwarding namespace lets a test change the workspace state
// between the route's readiness check and its input read, the window the
// object's own purpose fence exists for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset } from 'cloudflare:test';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

// Page-only redirects (researcherAccess.ts); the React client bundle behind
// next/navigation does not load outside Next.
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

const providerFactory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/providers')>(),
  getInterviewProvider: providerFactory,
}));

import { POST as aggregatePOST } from '../../src/app/api/synthesis/aggregate/route';
import { POST as followupPOST } from '../../src/app/api/studies/[id]/generate-followup/route';
import { GET as interviewsGET } from '../../src/app/api/interviews/route';
import { GET as studiesGET } from '../../src/app/api/studies/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '../../src/lib/auth';
import { loadAggregateInputs } from '../../src/lib/aggregateInputs';
import { createDurableWorkspaceStore, MAX_LIST_INTERVIEWS_BYTES } from '../../src/lib/storage/durableObject';
import { hmacSha256Hex } from '../../src/lib/digest';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '../../src/lib/runtime/workerInvocation';
import type { StoredInterview, StoredStudy } from '../../src/types';
import { createStudy, DAY, sampleInterview, setMaintenance, sha256Hex, sql, studyConfig, T0, testEnv } from './fixtures';

const ADMIN_PASSWORD = 'synthetic-admin-password-0123456789';
const ORIGIN = String(testEnv.APP_BASE_URL);
const SALT = testEnv.RATE_LIMIT_SALT as string;

const runtime = globalThis as unknown as Record<symbol, unknown>;

const provider = {
  synthesizeAggregate: vi.fn(),
  generateFollowupStudy: vi.fn(async () => ({
    value: { name: 'Synthetic follow-up', researchQuestion: 'What else is synthetic?', coreQuestions: ['Why synthetic?'] },
    execution: { provider: 'openai', requestedModel: 'gpt-6.1-sol', model: 'gpt-6.1-sol-2031-01-01' },
  })),
};

type RpcCall = { method: string; input: unknown };

/**
 * Forwards every RPC to the real object selected by name, recording it; a
 * hook may run first (for example a maintenance transition) for one method.
 */
function forwardingNamespace(hooks: Partial<Record<string, (input: unknown) => Promise<void>>> = {}) {
  const calls: RpcCall[] = [];
  const namespace = {
    // Readiness checks the binding's shape (hostedConfig.ts).
    idFromName: (name: string) => testEnv.WORKSPACE_STORE.idFromName(name),
    getByName(name: string) {
      const real = testEnv.WORKSPACE_STORE.getByName(name) as unknown as Record<string, (input?: unknown) => Promise<unknown>>;
      return new Proxy({}, {
        get(_target, method: string) {
          return async (input?: unknown) => {
            calls.push({ method, input });
            await hooks[method]?.(input);
            return input === undefined ? real[method]() : real[method](input);
          };
        },
      });
    },
  };
  return { namespace, calls };
}

function useInvocation(namespace: unknown): void {
  const invocation: WorkerInvocation = {
    env: { ...testEnv, ADMIN_PASSWORD, WORKSPACE_STORE: namespace },
    identity: { kind: 'address', address: '203.0.113.7' },
  };
  runtime[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

beforeEach(async () => {
  await reset();
  cookieJar.clear();
  vi.stubEnv('ADMIN_PASSWORD', ADMIN_PASSWORD);
  useInvocation(testEnv.WORKSPACE_STORE);
  providerFactory.mockReturnValue(provider);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete runtime[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  providerFactory.mockReset();
  provider.synthesizeAggregate.mockReset();
  provider.generateFollowupStudy.mockClear();
});

async function researcherRequest(url: string, method: string, body?: unknown): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A legacy synthesized record at the study's revision: an eligible aggregate input. */
async function insertAnalyzed(studyId: string, id: string, createdAt: number, transcriptBytes = 0): Promise<StoredInterview> {
  const base = sampleInterview(studyId, id, createdAt);
  const record: StoredInterview = transcriptBytes > 0
    ? { ...base, transcript: [{ id: 'm1', role: 'user', content: 'x'.repeat(transcriptBytes), timestamp: createdAt }] }
    : base;
  await sql(
    `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, sample_fixture, study_revision)
     VALUES (?, ?, ?, ?, ?, ?, 0, 1)`,
    id,
    studyId,
    JSON.stringify(record),
    await sha256Hex(id),
    createdAt,
    createdAt + 1,
  );
  return record;
}

async function saveStoredAggregate(study: StoredStudy, interviewIds: string[]): Promise<void> {
  const saved = await testEnv.WORKSPACE_STORE.getByName(testEnv.WORKSPACE_ID).saveAggregate({
    aggregate: {
      studyId: study.id,
      studyRevision: study.revision,
      interviewIds,
      interviewCount: interviewIds.length,
      aiProvider: 'openai',
      aiModel: 'gpt-6.1-sol-2031-01-01',
      requestedAiModel: 'gpt-6.1-sol',
      commonThemes: [{ theme: 'Synthetic theme', frequency: 2, representativeQuotes: ['Synthetic'] }],
      divergentViews: [],
      keyFindings: ['Synthetic finding'],
      researchImplications: ['Synthetic implication'],
      bottomLine: 'Synthetic aggregate.',
      generatedAt: T0,
      savedAt: T0,
    },
    now: T0,
  });
  expect(saved).toBe('saved');
}

function realStore(namespace: unknown = testEnv.WORKSPACE_STORE) {
  return createDurableWorkspaceStore({ namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
}

describe('aggregate analysis', () => {
  it('a single analyzed interview is aggregated and saved', async () => {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    provider.synthesizeAggregate.mockResolvedValue({
      value: {
        commonThemes: [{ theme: 'One voice', frequency: 1, quoteRefs: [] }],
        divergentViews: [], keyFindings: ['A synthetic finding.'], researchImplications: [], bottomLine: 'One interview.',
      },
      execution: { provider: 'openai', requestedModel: 'gpt-6.1-sol', model: 'gpt-6.1-sol-2031-01-01' },
    });

    const response = await aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, 'POST', { studyId: study.id }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      synthesis: { interviewIds: ['session-a'], interviewCount: 1, savedAt: expect.any(Number) },
    });
    expect(provider.synthesizeAggregate).toHaveBeenCalledWith(expect.anything(), expect.any(Array), 1);
  });

  it('a study with no analyzed interview has nothing to aggregate and makes no provider call', async () => {
    const study = await createStudy();

    const response = await aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, 'POST', { studyId: study.id }));

    expect(response.status).toBe(400);
    expect(provider.synthesizeAggregate).not.toHaveBeenCalled();
  });
});

describe('aggregate inputs and follow-up generation under maintenance', () => {
  it('the aggregate helper is served while open and refused while draining', async () => {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    await insertAnalyzed(study.id, 'session-b', T0 - 2);
    const store = realStore(forwardingNamespace().namespace);

    expect(await loadAggregateInputs(store, study)).toMatchObject({ status: 'ok' });
    await setMaintenance('draining');
    expect(await loadAggregateInputs(store, study)).toEqual({ status: 'unavailable' });
  });

  it('aggregate synthesis is refused before any provider call when draining begins after its readiness check', async () => {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    await insertAnalyzed(study.id, 'session-b', T0 - 2);
    const { namespace, calls } = forwardingNamespace({
      readAggregateInputs: () => setMaintenance('draining'),
    });
    useInvocation(namespace);

    const response = await aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, 'POST', { studyId: study.id }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true });
    const methods = calls.map(({ method }) => method);
    expect(methods).toContain('readiness');
    expect(methods).not.toContain('saveAggregate');
    const inputs = calls.filter(({ method }) => method === 'readAggregateInputs');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].input).toMatchObject({ studyId: study.id, studyRevision: 1 });
    expect(providerFactory).not.toHaveBeenCalled();
    expect(provider.synthesizeAggregate).not.toHaveBeenCalled();
  });

  it('aggregate synthesis while draining throughout is refused by readiness before any input read', async () => {
    const study = await createStudy();
    await setMaintenance('draining');
    const { namespace, calls } = forwardingNamespace();
    useInvocation(namespace);

    const response = await aggregatePOST(await researcherRequest(`${ORIGIN}/api/synthesis/aggregate`, 'POST', { studyId: study.id }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ reason: 'maintenance' });
    expect(calls.map(({ method }) => method)).not.toContain('readAggregateInputs');
    expect(providerFactory).not.toHaveBeenCalled();
  });

  it('follow-up generation is served while draining from the stored aggregate, reading no interview', async () => {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    await insertAnalyzed(study.id, 'session-b', T0 - 2);
    await saveStoredAggregate(study, ['session-a', 'session-b']);
    await setMaintenance('draining');
    const { namespace, calls } = forwardingNamespace();
    useInvocation(namespace);

    const response = await followupPOST(
      await researcherRequest(`${ORIGIN}/api/studies/${study.id}/generate-followup`, 'POST', {}),
      { params: Promise.resolve({ id: study.id }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ followUpConfig: { parentStudyId: study.id } });
    expect(calls.map(({ method }) => method)).not.toContain('readAggregateInputs');
    expect(provider.generateFollowupStudy).toHaveBeenCalledTimes(1);
  });

  it('follow-up generation is refused before the provider when frozen begins after its readiness check', async () => {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    await insertAnalyzed(study.id, 'session-b', T0 - 2);
    await saveStoredAggregate(study, ['session-a', 'session-b']);
    const { namespace } = forwardingNamespace({
      admitResearcherAiRequest: () => setMaintenance('frozen'),
    });
    useInvocation(namespace);

    const response = await followupPOST(
      await researcherRequest(`${ORIGIN}/api/studies/${study.id}/generate-followup`, 'POST', {}),
      { params: Promise.resolve({ id: study.id }) },
    );

    expect(response.status).toBe(503);
    expect(provider.generateFollowupStudy).not.toHaveBeenCalled();
  });
});

describe('researcher AI budget through the real object', () => {
  const workspaceKey = (operation: string, windowSeconds: number) =>
    hmacSha256Hex(SALT, `researcher-ai:${operation}:researcher:${windowSeconds}:workspace`);

  async function preparedFollowup() {
    const study = await createStudy();
    await insertAnalyzed(study.id, 'session-a', T0 - 1);
    await insertAnalyzed(study.id, 'session-b', T0 - 2);
    await saveStoredAggregate(study, ['session-a', 'session-b']);
    return async () => followupPOST(
      await researcherRequest(`${ORIGIN}/api/studies/${study.id}/generate-followup`, 'POST', {}),
      { params: Promise.resolve({ id: study.id }) },
    );
  }

  it('a served follow-up charges the salted session and workspace windows once', async () => {
    const followup = await preparedFollowup();

    expect((await followup()).status).toBe(200);

    const rows = await sql<{ scope_key: string; count: number; window_seconds: number }>(
      `SELECT scope_key, count, window_seconds FROM budget_windows ORDER BY window_seconds`,
    );
    expect(rows).toEqual([
      { scope_key: expect.stringMatching(/^[a-f0-9]{64}$/), count: 1, window_seconds: 3_600 },
      { scope_key: await workspaceKey('followup', 86_400), count: 1, window_seconds: 86_400 },
    ]);
  });

  it('an exhausted workspace budget answers 429 before the provider, whatever the session', async () => {
    const followup = await preparedFollowup();
    await sql(
      `INSERT INTO budget_windows (scope_key, count, window_seconds, expires_at) VALUES (?, 100, 86400, ?)`,
      await workspaceKey('followup', 86_400),
      Date.now() + DAY,
    );

    const response = await followup();

    expect(response.status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(86_000);
    expect(providerFactory).not.toHaveBeenCalled();
    expect(provider.generateFollowupStudy).not.toHaveBeenCalled();
  });
});

describe('interview lists past the Worker byte ceiling', () => {
  it('/api/interviews and the study-scoped list answer 413 when the records exceed the ceiling, never a partial list', async () => {
    const study = await createStudy();
    // 34 records near the 512,000-byte save cap: about 17 MB, over the 16 MiB ceiling.
    const recordBytes = 500_000;
    const rows = Math.ceil(MAX_LIST_INTERVIEWS_BYTES / recordBytes) + 1;
    for (let index = 0; index < rows; index += 1) {
      await insertAnalyzed(study.id, `session-large-${String(index).padStart(3, '0')}`, T0 - DAY - index, recordBytes);
    }

    const scoped = await interviewsGET(await researcherRequest(`${ORIGIN}/api/interviews?studyId=${study.id}`, 'GET'));
    expect(scoped.status).toBe(413);
    expect(await scoped.json()).not.toHaveProperty('interviews');

    const all = await interviewsGET(await researcherRequest(`${ORIGIN}/api/interviews`, 'GET'));
    expect(all.status).toBe(413);
    expect(await all.json()).not.toHaveProperty('interviews');
  });
});

describe('study lists past one RPC response', () => {
  function largeStudyConfig(id: string) {
    return studyConfig(id, {
      description: 'd'.repeat(10_000),
      consentText: 'c'.repeat(20_000),
      coreQuestions: Array.from({ length: 45 }, () => 'x'.repeat(2_000)),
    });
  }

  async function insertLargeStudies(rows: number): Promise<void> {
    for (let index = 0; index < rows; index += 1) {
      const id = `b0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
      await sql(
        `INSERT INTO studies (id, config_json, revision, created_at, updated_at, interview_count, is_locked, sample_fixture)
         VALUES (?, ?, 1, ?, ?, 0, 0, 0)`,
        id,
        JSON.stringify(largeStudyConfig(id)),
        T0 - index,
        T0 - index,
      );
    }
  }

  it('?view=summary lists 300 maximum-size studies (over 32 MiB stored) as list items, never a 503 or a 413', async () => {
    await researcherRequest(`${ORIGIN}/api/studies`, 'GET');
    await insertLargeStudies(300);

    const response = await studiesGET(await researcherRequest(`${ORIGIN}/api/studies?view=summary`, 'GET'));
    expect(response.status).toBe(200);
    const body = await response.json() as { studies: Array<{ id: string; config: object; coreQuestionCount: number }> };
    expect(body.studies).toHaveLength(300);
    expect(body.studies[0]).toMatchObject({ id: 'b0000000-0000-4000-8000-000000000000', coreQuestionCount: 45 });
    expect(Object.keys(body.studies[0].config).sort()).toEqual(['description', 'name']);
  });

  it('without a view the same 300 studies answer 413 (whole studies past the Worker ceiling), never a 503 or a partial list', async () => {
    await researcherRequest(`${ORIGIN}/api/studies`, 'GET');
    await insertLargeStudies(300);

    for (const url of [`${ORIGIN}/api/studies`, `${ORIGIN}/api/studies?view=full`]) {
      const response = await studiesGET(await researcherRequest(url, 'GET'));
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: 'This study list is too large to load at once.' });
    }
  });

  it('without a view, studies that fit are listed whole (the legacy response)', async () => {
    await researcherRequest(`${ORIGIN}/api/studies`, 'GET');
    await insertLargeStudies(40);

    const response = await studiesGET(await researcherRequest(`${ORIGIN}/api/studies`, 'GET'));
    expect(response.status).toBe(200);
    const body = await response.json() as { studies: Array<{ id: string; config: ReturnType<typeof largeStudyConfig> }> };
    expect(body.studies).toHaveLength(40);
    expect(body.studies[39].config).toEqual(largeStudyConfig('b0000000-0000-4000-8000-000000000039'));
    expect(body.studies[0]).not.toHaveProperty('coreQuestionCount');
  });

  it('an unknown or repeated view is a 400', async () => {
    for (const query of ['view=compact', 'view=', 'view=summary&view=full']) {
      const response = await studiesGET(await researcherRequest(`${ORIGIN}/api/studies?${query}`, 'GET'));
      expect(response.status).toBe(400);
    }
  });
});
