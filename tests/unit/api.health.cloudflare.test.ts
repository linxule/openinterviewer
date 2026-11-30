// @vitest-environment node
//
// Readiness through the real configuration validator, store factory and
// Durable Object client: a fake Worker invocation provides the bindings, and
// the object behind WORKSPACE_STORE records every RPC (readiness may make
// only the `readiness` call).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET as healthGET } from '@/app/api/health/ready/route';
import { GET as readinessGET } from '@/app/api/config/readiness/route';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '@/lib/runtime/workerInvocation';
import type { StoreReadiness } from '@/lib/storage/types';

const CLOUDFLARE_ENV: Record<string, string> = {
  AI_TRANSPORT: 'direct',
  AI_PROVIDER: 'openai',
  APP_BASE_URL: 'https://openinterviewer.example.workers.dev',
  ADMIN_PASSWORD: 'synthetic-admin-password-1',
  SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  OPERATOR_TOKEN: 'synthetic-operator-token-0123456789abcdefg',
  OPENAI_API_KEY: 'synthetic-openai-provider-key',
  WORKSPACE_ID: 'ws_0123456789abcdef0123456789abcdef',
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};
const MANAGED_ENV = [...Object.keys(CLOUDFLARE_ENV), 'NODE_ENV'];

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let savedEnv: Record<string, string | undefined> = {};
let rpcCalls: string[] = [];
let readiness: ReturnType<typeof vi.fn<() => Promise<StoreReadiness>>>;

// Any RPC other than readiness() would be a write, dispatch or read that
// readiness must never perform; record every call.
const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async () => {
      rpcCalls.push(property);
      if (property === 'readiness') return readiness();
      throw new Error(`unexpected RPC ${property}`);
    };
  },
});
const workspaceNamespace = { idFromName: () => ({}), getByName: () => workspaceStub };
const analysisQueue = { send: async () => undefined, sendBatch: async () => undefined };

function installInvocation(bindings: Record<string, unknown>): void {
  const invocation: WorkerInvocation = {
    env: { ...CLOUDFLARE_ENV, ...bindings },
    identity: { kind: 'address', address: '203.0.113.7' },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

beforeEach(() => {
  savedEnv = Object.fromEntries(MANAGED_ENV.map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(CLOUDFLARE_ENV)) process.env[name] = value;
  Reflect.deleteProperty(process.env, 'NODE_ENV');
  installInvocation({ WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue });
  rpcCalls = [];
  readiness = vi.fn(async (): Promise<StoreReadiness> => ({ status: 'ready', maintenance: 'open' }));
});

afterEach(() => {
  vi.useRealTimers();
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  for (const name of MANAGED_ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  expect(rpcCalls.filter((name) => name !== 'readiness')).toEqual([]);
});

describe('/api/health/ready', () => {
  it('reports ready after one bounded workspace readiness check', async () => {
    const response = await healthGET();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ready: true,
      checks: { configuration: true, workspaceStore: true, analysisQueue: true },
    });
    expect(rpcCalls).toEqual(['readiness']);
  });

  it.each<[string, StoreReadiness]>([
    ['unavailable', { status: 'unavailable' }],
    ['uninitialized', { status: 'held', reason: 'workspace-uninitialized' }],
    ['schema unsupported', { status: 'held', reason: 'schema-unsupported' }],
    ['identity mismatch', { status: 'held', reason: 'workspace-identity-mismatch', maintenance: 'open' }],
    ['recovery epoch mismatch', { status: 'held', reason: 'recovery-epoch-mismatch', maintenance: 'open' }],
    ['maintenance hold', { status: 'held', reason: 'maintenance', maintenance: 'frozen' }],
    ['frozen maintenance', { status: 'ready', maintenance: 'frozen' }],
    ['draining maintenance', { status: 'ready', maintenance: 'draining' }],
  ])('returns 503 when the workspace is %s', async (_label, result) => {
    readiness.mockResolvedValue(result);
    const response = await healthGET();

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ready: false,
      checks: { configuration: true, workspaceStore: false, analysisQueue: true },
    });
  });

  it('returns 503 when the readiness RPC throws or answers outside its closed union', async () => {
    readiness.mockRejectedValue(new Error('rpc failed: secret detail'));
    const rejected = await healthGET();
    expect(rejected.status).toBe(503);
    expect(JSON.stringify(await rejected.json())).not.toContain('secret detail');

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    readiness.mockResolvedValue({ status: 'ready', maintenance: 'unheard-of' } as unknown as StoreReadiness);
    const unknown = await healthGET();
    expect(unknown.status).toBe(503);
    expect((await unknown.json()).checks.workspaceStore).toBe(false);
    vi.restoreAllMocks();
  });

  it('bounds the workspace readiness RPC at 2 seconds', async () => {
    vi.useFakeTimers();
    readiness.mockReturnValue(new Promise<StoreReadiness>(() => undefined));
    let settled = false;
    const pending = healthGET().then((response) => {
      settled = true;
      return response;
    });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;
    expect(response.status).toBe(503);
    expect((await response.json()).checks).toEqual({
      configuration: true,
      workspaceStore: false,
      analysisQueue: true,
    });
  });

  it('reports a missing Queue binding without probing the workspace', async () => {
    installInvocation({ WORKSPACE_STORE: workspaceNamespace });
    const response = await healthGET();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      ready: false,
      checks: { configuration: false, workspaceStore: false, analysisQueue: false },
    });
    expect(rpcCalls).toEqual([]);
  });

  it('reports a missing Durable Object binding without probing the workspace', async () => {
    installInvocation({ ANALYSIS_QUEUE: analysisQueue });
    const response = await healthGET();

    expect(response.status).toBe(503);
    expect((await response.json()).checks).toEqual({
      configuration: false,
      workspaceStore: false,
      analysisQueue: true,
    });
    expect(rpcCalls).toEqual([]);
  });

  it('does not probe or expose details when configuration is invalid', async () => {
    process.env.SESSION_SECRET = 'short';
    const response = await healthGET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.checks.configuration).toBe(false);
    expect(JSON.stringify(body)).not.toContain('weak_session_secret');
    expect(rpcCalls).toEqual([]);
  });

  it('is not ready outside a Worker invocation because no binding is visible', async () => {
    delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
    const response = await healthGET();

    expect(response.status).toBe(503);
    expect((await response.json()).checks).toEqual({
      configuration: false,
      workspaceStore: false,
      analysisQueue: false,
    });
  });

  it('an unsupported AI_TRANSPORT is not ready and the workspace is not probed', async () => {
    process.env.AI_TRANSPORT = 'gateway';
    const response = await healthGET();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      ready: false,
      checks: { configuration: false, workspaceStore: false, analysisQueue: true },
    });
    expect(rpcCalls).toEqual([]);
  });
});

describe('/api/config/readiness', () => {
  it('keeps the 200 contract and reports the transport when ready', async () => {
    const response = await readinessGET();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      aiTransport: 'direct',
      ready: true,
      errors: [],
    });
    expect(readiness).toHaveBeenCalledTimes(1);
  });

  it.each<[StoreReadiness, string]>([
    [{ status: 'unavailable' }, 'workspace_unavailable'],
    [{ status: 'held', reason: 'workspace-uninitialized' }, 'workspace_uninitialized'],
    [{ status: 'held', reason: 'workspace-unconfigured' }, 'workspace_unconfigured'],
    [{ status: 'held', reason: 'schema-unsupported' }, 'workspace_schema_unsupported'],
    [{ status: 'held', reason: 'workspace-identity-mismatch' }, 'workspace_identity_mismatch'],
    [{ status: 'held', reason: 'recovery-epoch-mismatch' }, 'workspace_recovery_epoch_mismatch'],
    [{ status: 'held', reason: 'maintenance', maintenance: 'recovery' }, 'workspace_maintenance'],
    [{ status: 'ready', maintenance: 'draining' }, 'workspace_maintenance'],
  ])('maps %j to ready:false with %s', async (result, error) => {
    readiness.mockResolvedValue(result);
    const response = await readinessGET();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ready: false,
      aiTransport: 'direct',
      errors: [error],
    });
  });

  it('maps a thrown or timed-out readiness RPC to workspace_unavailable', async () => {
    readiness.mockRejectedValue(new Error('rpc failed'));
    expect(await (await readinessGET()).json()).toMatchObject({ ready: false, errors: ['workspace_unavailable'] });

    vi.useFakeTimers();
    readiness.mockReturnValue(new Promise<StoreReadiness>(() => undefined));
    const pending = readinessGET();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await (await pending).json()).toMatchObject({ ready: false, errors: ['workspace_unavailable'] });
  });

  it('returns configuration errors without probing the workspace', async () => {
    installInvocation({ WORKSPACE_STORE: workspaceNamespace });
    process.env.WORKSPACE_ID = 'ws_not-valid';
    const response = await readinessGET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      aiTransport: 'direct',
      ready: false,
      errors: ['invalid_workspace_id', 'missing_analysis_queue_binding'],
    });
    expect(rpcCalls).toEqual([]);
  });

  it('an unsupported AI_TRANSPORT reports no transport', async () => {
    process.env.AI_TRANSPORT = 'gateway';
    expect(await (await readinessGET()).json()).toEqual({
      aiTransport: null,
      ready: false,
      errors: ['invalid_ai_transport'],
    });
    expect(rpcCalls).toEqual([]);
  });
});
