// @vitest-environment node
//
// GET /api/config/status. Real configuration, session verification and
// request context; the WorkspaceStore stub records any RPC (the route needs
// none).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  cookieJar,
  installInvocation as installWorkerInvocation,
  OPENAI_PROVIDER,
  stubEnv,
} from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

import { GET as statusGET } from '@/app/api/config/status/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';

const OPENAI_KEY = OPENAI_PROVIDER.OPENAI_API_KEY;
const CLOUDFLARE_ENV = cloudflareEnv(OPENAI_PROVIDER);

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
  installWorkerInvocation(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspaceNamespace, ANALYSIS_QUEUE: analysisQueue, ...env },
    { kind: 'address', address: '203.0.113.7' },
  );
}

beforeEach(async () => {
  // ANTHROPIC_API_KEY is stubbed unchanged so a test that sets it is undone.
  stubEnv({ ...CLOUDFLARE_ENV, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, NODE_ENV: undefined });
  installInvocation();
  rpcCalls = [];
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  expect(rpcCalls).toEqual([]);
});

describe('GET /api/config/status', () => {
  it('reports key availability as booleans only, never the gateway token', async () => {
    const response = await statusGET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      hasAnthropicKey: false,
      hasGeminiKey: false,
      hasOpenAiKey: true,
      hasOpenRouterKey: false,
      hasVoiceTranscription: false,
      analysisLanguage: 'en',
    });
    expect(JSON.stringify(body)).not.toContain(OPENAI_KEY);
    expect(JSON.stringify(body)).not.toContain(CLOUDFLARE_ENV.CF_AI_GATEWAY_TOKEN);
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
});
