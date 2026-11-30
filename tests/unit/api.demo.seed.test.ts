// @vitest-environment node
//
// POST and DELETE /api/demo/seed with real configuration, readiness gate,
// session verification and Durable Object client; only the object behind
// WORKSPACE_STORE is scripted, and it records every RPC. The store outcome
// table for both verbs is in api.studies.cloudflare.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

import { DELETE, POST } from '@/app/api/demo/seed/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { DEMO_INTERVIEWS, DEMO_STORED_STUDY, DEMO_STUDIES } from '@/lib/demoData';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '@/lib/runtime/workerInvocation';
import type { StoredStudy } from '@/types';

const WORKSPACE_ID = 'ws_0123456789abcdef0123456789abcdef';
const INSTALLATION_ENV: Record<string, string> = {
  AI_TRANSPORT: 'direct',
  APP_BASE_URL: 'https://openinterviewer.example.workers.dev',
  ADMIN_PASSWORD: 'synthetic-admin-password-1',
  SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  GEMINI_API_KEY: 'synthetic-gemini-provider-key',
  WORKSPACE_ID,
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};
const MANAGED_ENV = [...Object.keys(INSTALLATION_ENV), 'AI_PROVIDER', 'NODE_ENV'];

type RpcCall = { method: string; input: unknown };
const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let savedEnv: Record<string, string | undefined> = {};
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, (input: never) => unknown> = {};

const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async (input: unknown) => {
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

beforeEach(async () => {
  savedEnv = Object.fromEntries(MANAGED_ENV.map((name) => [name, process.env[name]]));
  for (const name of MANAGED_ENV) delete process.env[name];
  Object.assign(process.env, INSTALLATION_ENV);
  const invocation: WorkerInvocation = {
    env: { ...INSTALLATION_ENV, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: { send: async () => undefined } },
    identity: { kind: 'address', address: '203.0.113.7' },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
  rpcCalls = [];
  handlers = { readiness: () => ({ status: 'ready', maintenance: 'open' }) };
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  for (const name of MANAGED_ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  vi.restoreAllMocks();
});

describe('authenticated sample-workspace seed', () => {
  it('keeps every synthetic interview eligible for its study revision', () => {
    expect(DEMO_INTERVIEWS).toHaveLength(3);
    expect(DEMO_INTERVIEWS.every(
      interview => interview.studyRevision === DEMO_STORED_STUDY.revision
    )).toBe(true);
  });

  it('seeds copies of the fixtures on the default provider and keeps its reasoning option', async () => {
    handlers.seedSampleWorkspace = () => ({ status: 'seeded', studiesSeeded: 1, interviewsSeeded: 3 });

    const response = await POST();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: 'Sample workspace data loaded successfully',
      data: { studiesSeeded: 1, interviewsSeeded: 3, aggregateSynthesisAvailable: true },
    });
    // One readiness read, then the one seeding operation: no fixture read first.
    expect(rpcCalls.map((call) => call.method)).toEqual(['readiness', 'seedSampleWorkspace']);
    const input = rpcCalls[1].input as { studies: StoredStudy[]; interviews: Array<{ id: string; studyRevision: number }> };
    expect(input.studies[0]).not.toBe(DEMO_STUDIES[0]);
    expect(input.studies[0].config).not.toBe(DEMO_STUDIES[0].config);
    expect(input.studies[0].config).toMatchObject({ aiProvider: 'gemini', enableReasoning: true });
    expect(input.interviews.map((interview) => interview.id)).toEqual(DEMO_INTERVIEWS.map((interview) => interview.id));
    expect(input.interviews.every((interview) => interview.studyRevision === input.studies[0].revision)).toBe(true);
  });

  it('a seed reply outside the closed outcome union is a storage failure, never success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    handlers.seedSampleWorkspace = () => ({ status: 'seeded-ish', studiesSeeded: 1, interviewsSeeded: 3 });

    const response = await POST();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: 'Workspace storage is temporarily unavailable. Try again before loading sample workspace data.',
      retryable: true,
    });
  });

  it('a clear whose RPC fails is reported as possibly partial (503), never as cleared', async () => {
    handlers.clearSampleWorkspace = () => {
      throw new Error('rpc failed');
    };

    const response = await DELETE();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true, reason: 'ambiguous' });
    expect(rpcCalls.map((call) => call.method)).toEqual(['clearSampleWorkspace']);
    expect(rpcCalls[0].input).toMatchObject({
      studyIds: DEMO_STUDIES.map((study) => study.id),
      interviewIds: DEMO_INTERVIEWS.map((interview) => interview.id),
    });
  });

  it.each([
    ['POST', POST],
    ['DELETE', DELETE],
  ] as const)('%s requires an authenticated researcher before any storage call', async (_method, handler) => {
    cookieJar.clear();
    expect((await handler()).status).toBe(401);

    cookieJar.set(SESSION_COOKIE_NAME, 'forged.session.token');
    expect((await handler()).status).toBe(401);
    expect(rpcCalls).toEqual([]);
  });
});
