// @vitest-environment node
//
// GET /api/config/status. Real configuration, session verification and
// request context; the WorkspaceStore stub records any RPC (the route needs
// none).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

import { GET as statusGET } from '@/app/api/config/status/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '@/lib/runtime/workerInvocation';

const WORKSPACE_ID = 'ws_0123456789abcdef0123456789abcdef';
const OPENAI_KEY = 'synthetic-openai-provider-key';
const CLOUDFLARE_ENV: Record<string, string> = {
  AI_TRANSPORT: 'direct',
  AI_PROVIDER: 'openai',
  APP_BASE_URL: 'https://openinterviewer.example.workers.dev',
  ADMIN_PASSWORD: 'synthetic-admin-password-1',
  SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  OPERATOR_TOKEN: 'synthetic-operator-token-0123456789abcdefg',
  OPENAI_API_KEY: OPENAI_KEY,
  WORKSPACE_ID,
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};
const MANAGED_ENV = [...Object.keys(CLOUDFLARE_ENV), 'ANTHROPIC_API_KEY', 'NODE_ENV'];

const runtimeGlobals = globalThis as unknown as Record<symbol, unknown>;
let savedEnv: Record<string, string | undefined> = {};
let rpcCalls: string[] = [];

const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async () => {
      rpcCalls.push(property);
      throw new Error(`unexpected RPC ${property}`);
    };
  },
});
const workspaceNamespace = { idFromName: () => ({}), getByName: () => workspaceStub };

function installInvocation(env: Record<string, unknown> = {}): void {
  const invocation: WorkerInvocation = {
    env: { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: { send: async () => undefined }, ...env },
    identity: { kind: 'address', address: '203.0.113.7' },
    source: 'fetch',
  };
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

beforeEach(async () => {
  savedEnv = Object.fromEntries(MANAGED_ENV.map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(CLOUDFLARE_ENV)) process.env[name] = value;
  Reflect.deleteProperty(process.env, 'NODE_ENV');
  installInvocation();
  rpcCalls = [];
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());
});

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  for (const name of MANAGED_ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  expect(rpcCalls).toEqual([]);
});

describe('GET /api/config/status', () => {
  it('reports the transport and key availability, keys as booleans only', async () => {
    const response = await statusGET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      aiTransport: 'direct',
      hasAnthropicKey: false,
      hasGeminiKey: false,
      hasOpenAiKey: true,
      hasOpenRouterKey: false,
      hasVoiceTranscription: false,
      analysisLanguage: 'en',
    });
    expect(JSON.stringify(body)).not.toContain(OPENAI_KEY);
  });

  it('reports Cloudflare AI Gateway, with availability still decided by the bound keys', async () => {
    process.env.AI_TRANSPORT = 'cloudflare-gateway';
    installInvocation({
      AI_TRANSPORT: 'cloudflare-gateway',
      CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CF_AI_GATEWAY_ID: 'oi-unit-test',
      CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
    });
    const body = await (await statusGET()).json();
    expect(body).toEqual({
      aiTransport: 'cloudflare-gateway',
      hasAnthropicKey: false,
      hasGeminiKey: false,
      hasOpenAiKey: true,
      hasOpenRouterKey: false,
      hasVoiceTranscription: false,
      analysisLanguage: 'en',
    });
    expect(JSON.stringify(body)).not.toContain('synthetic-ai-gateway-run-token');
  });

  it('provider key availability comes from the Worker invocation env', async () => {
    process.env.ANTHROPIC_API_KEY = 'synthetic-anthropic-key-in-process-env';
    installInvocation({ OPENAI_API_KEY: undefined });
    const body = await (await statusGET()).json();
    expect(body.hasAnthropicKey).toBe(false);
    expect(body.hasOpenAiKey).toBe(false);
  });

  it('requires a researcher session (401)', async () => {
    cookieJar.clear();
    expect((await statusGET()).status).toBe(401);
  });

  it('a missing workspace binding is 503, never a signed-out 401', async () => {
    installInvocation({ WORKSPACE_STORE: undefined });
    const response = await statusGET();
    expect(response.status).toBe(503);
  });

  it('an unsupported AI_TRANSPORT is 503, never a signed-out 401', async () => {
    process.env.AI_TRANSPORT = 'gateway';
    expect((await statusGET()).status).toBe(503);
  });
});
