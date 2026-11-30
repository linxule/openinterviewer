// @vitest-environment node

// on the Cloudflare target: every native adapter is constructed with an
// explicit endpoint, so the SDKs' environment defaults (base URL, bearer
// token, organization/project, Vertex selection) can never move or change a
// request, and a missing key never falls back to process.env. Real SDKs; only
// global fetch is stubbed, and it answers every request with a synthetic 400.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIProvider } from '@/lib/ai';
import { ClaudeProvider } from '@/lib/providers/claude';
import {
  CF_AIG_HEADER_NAMES,
  cfAigRequestHeaders,
  GATEWAY_SLUG,
  providerEndpoint,
  providerRouteErrors,
  resolveProviderRoute,
  SDK_ENV_OVERRIDE_NAMES,
  sdkEnvOverrides,
  withExactGatewayHeaders,
} from '@/lib/providers/endpoint';
import { GeminiProvider } from '@/lib/providers/gemini';
import { getInterviewProvider } from '@/lib/providers';
import { OpenAIProvider } from '@/lib/providers/openai';
import { OpenRouterProvider } from '@/lib/providers/openrouter';
import type { AIProviderType } from '@/types';
import { makeStudyConfig } from '../fixtures/models';
import { CLOUDFLARE_SDK_OVERRIDE_NAMES } from '../../scripts/check-setup.mjs';

// What a stray Worker var or secret could set. The SDKs read these when
// constructed without explicit options.
const OVERRIDES: Record<string, string> = {
  ANTHROPIC_BASE_URL: 'https://anthropic-override.invalid',
  ANTHROPIC_AUTH_TOKEN: 'synthetic-override-bearer',
  OPENAI_BASE_URL: 'https://openai-override.invalid/v1',
  OPENAI_ORG_ID: 'org-synthetic-override',
  OPENAI_PROJECT_ID: 'proj-synthetic-override',
  GOOGLE_GEMINI_BASE_URL: 'https://gemini-override.invalid',
  GOOGLE_GENAI_USE_VERTEXAI: 'true',
  OPENROUTER_BASE_URL: 'https://openrouter-override.invalid/api/v1',
};

const KEYS = {
  claude: 'sk-ant-synthetic-key',
  openai: 'sk-synthetic-openai-key',
  gemini: 'synthetic-gemini-key',
  openrouter: 'sk-or-synthetic-key',
} satisfies Record<AIProviderType, string>;

const MODELS = {
  claude: 'claude-sonnet-5',
  openai: 'gpt-6.1-sol',
  gemini: 'gemini-3.8-flash',
  openrouter: 'openai/gpt-6.1-sol',
} satisfies Record<AIProviderType, string>;

/** The request path each SDK appends to its base URL. */
const REQUEST_PATH = {
  claude: '/v1/messages',
  openai: '/responses',
  gemini: '/v1beta/interactions',
  openrouter: '/chat/completions',
} satisfies Record<AIProviderType, string>;

const ADAPTERS = {
  claude: ClaudeProvider,
  openai: OpenAIProvider,
  gemini: GeminiProvider,
  openrouter: OpenRouterProvider,
} satisfies Record<AIProviderType, unknown>;

const behavior = { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] };
const history = [{ id: 'm1', role: 'user' as const, content: 'Hello', timestamp: 1 }];

type Captured = { url: string; headers: Record<string, string> };
let captured: Captured[] = [];
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  const touched = [
    ...Object.keys(OVERRIDES),
    'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY',
  ];
  for (const name of touched) saved[name] = process.env[name];
  Object.assign(process.env, OVERRIDES);
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  captured = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    captured.push({ url: request.url, headers: Object.fromEntries(request.headers.entries()) });
    return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'synthetic refusal' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function firstRequest(provider: AIProvider, type: AIProviderType): Promise<Captured> {
  await provider
    .synthesizeInterview(history, makeStudyConfig({ aiProvider: type, aiModel: MODELS[type] }), behavior, null)
    .then(() => undefined, () => undefined);
  expect(captured.length).toBeGreaterThanOrEqual(1);
  return captured[0];
}

const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const GATEWAY_ID = 'oi-example-staging';
const RUN_TOKEN = 'synthetic-ai-gateway-run-token-0123456789';
const GATEWAY_ENV = {
  CF_AI_GATEWAY_ACCOUNT_ID: ACCOUNT_ID,
  CF_AI_GATEWAY_ID: GATEWAY_ID,
  CF_AI_GATEWAY_TOKEN: RUN_TOKEN,
};
const GATEWAY_ROUTE = { accountId: ACCOUNT_ID, gatewayId: GATEWAY_ID, token: RUN_TOKEN } as const;
const gatewayRequestUrl = (type: AIProviderType) => `${providerEndpoint(type, GATEWAY_ROUTE).baseURL}${REQUEST_PATH[type]}`;

describe('provider endpoint seams', () => {
  it('refuses an SDK override name', () => {
    for (const name of SDK_ENV_OVERRIDE_NAMES) {
      expect(resolveProviderRoute({ ...GATEWAY_ENV, [name]: '' })).toEqual({ ok: false, error: 'provider_sdk_env_override' });
    }
    expect(sdkEnvOverrides({ OPENAI_LOG: 'debug', GEMINI_API_KEY: 'k', OTHER: 'x' })).toEqual(['OPENAI_LOG']);
  });

  it('resolves the Cloudflare AI Gateway route from exact, validated identifiers and a Run token, and ignores a 5.x AI_TRANSPORT', () => {
    expect(resolveProviderRoute(GATEWAY_ENV)).toEqual({ ok: true, route: GATEWAY_ROUTE });
    for (const value of ['direct', 'cloudflare-gateway', 'anything']) {
      expect(resolveProviderRoute({ ...GATEWAY_ENV, AI_TRANSPORT: value })).toEqual({ ok: true, route: GATEWAY_ROUTE });
    }
  });

  it('has no route without the gateway settings: a 5.x direct env reports every gateway error', () => {
    const direct = { AI_TRANSPORT: 'direct', CF_AI_GATEWAY_ACCOUNT_ID: '', CF_AI_GATEWAY_ID: '' };
    expect(resolveProviderRoute(direct)).toEqual({ ok: false, error: 'invalid_cf_ai_gateway_account_id' });
    expect(providerRouteErrors(direct)).toEqual(['invalid_cf_ai_gateway_account_id', 'invalid_cf_ai_gateway_id', 'missing_cf_ai_gateway_token']);
    expect(providerRouteErrors({})).toEqual(['invalid_cf_ai_gateway_account_id', 'invalid_cf_ai_gateway_id', 'missing_cf_ai_gateway_token']);
  });

  it.each<[string, Record<string, string | undefined>, string]>([
    ['a missing account ID', { CF_AI_GATEWAY_ACCOUNT_ID: undefined }, 'invalid_cf_ai_gateway_account_id'],
    ['an uppercase account ID', { CF_AI_GATEWAY_ACCOUNT_ID: ACCOUNT_ID.toUpperCase() }, 'invalid_cf_ai_gateway_account_id'],
    ['a padded account ID', { CF_AI_GATEWAY_ACCOUNT_ID: ` ${ACCOUNT_ID}` }, 'invalid_cf_ai_gateway_account_id'],
    ['a short account ID', { CF_AI_GATEWAY_ACCOUNT_ID: ACCOUNT_ID.slice(1) }, 'invalid_cf_ai_gateway_account_id'],
    ['the default gateway', { CF_AI_GATEWAY_ID: 'default' }, 'invalid_cf_ai_gateway_id'],
    ['an empty gateway ID', { CF_AI_GATEWAY_ID: '' }, 'invalid_cf_ai_gateway_id'],
    ['a gateway ID with a slash', { CF_AI_GATEWAY_ID: 'oi/other' }, 'invalid_cf_ai_gateway_id'],
    ['an uppercase gateway ID', { CF_AI_GATEWAY_ID: 'OI-Staging' }, 'invalid_cf_ai_gateway_id'],
    ['a trailing-hyphen gateway ID', { CF_AI_GATEWAY_ID: 'oi-' }, 'invalid_cf_ai_gateway_id'],
    ['a 65-character gateway ID', { CF_AI_GATEWAY_ID: 'a'.repeat(65) }, 'invalid_cf_ai_gateway_id'],
    ['a missing token', { CF_AI_GATEWAY_TOKEN: undefined }, 'missing_cf_ai_gateway_token'],
    ['an empty token', { CF_AI_GATEWAY_TOKEN: '' }, 'missing_cf_ai_gateway_token'],
    ['a short token', { CF_AI_GATEWAY_TOKEN: 'x'.repeat(31) }, 'weak_cf_ai_gateway_token'],
    ['a token with whitespace', { CF_AI_GATEWAY_TOKEN: `${RUN_TOKEN} ` }, 'weak_cf_ai_gateway_token'],
  ])('refuses %s', (_label, override, error) => {
    const env: Record<string, string | undefined> = { ...GATEWAY_ENV, ...override };
    for (const [name, value] of Object.entries(override)) if (value === undefined) delete env[name];
    expect(resolveProviderRoute(env)).toEqual({ ok: false, error });
    expect(providerRouteErrors(env)).toEqual([error]);
  });

  it.each(Object.keys(GATEWAY_SLUG) as AIProviderType[])('sends %s to its native gateway path with exactly six cf-aig headers', (type) => {
    const endpoint = providerEndpoint(type, GATEWAY_ROUTE);
    expect(endpoint.baseURL).toBe(`https://gateway.ai.cloudflare.com/v1/${ACCOUNT_ID}/${GATEWAY_ID}/${GATEWAY_SLUG[type]}`);
    expect(endpoint.headers).toEqual({
      'cf-aig-authorization': `Bearer ${RUN_TOKEN}`,
      'cf-aig-collect-log': 'false',
      'cf-aig-collect-log-payload': 'false',
      'cf-aig-skip-cache': 'true',
      'cf-aig-max-attempts': '1',
      'cf-aig-no-wholesale': 'true',
    });
    expect(new Set(Object.keys(endpoint.headers))).toEqual(new Set(CF_AIG_HEADER_NAMES));
  });

  it('makes the cf-aig set exact whatever a request already carried', () => {
    const headers = new Headers({
      'cf-aig-cache-key': 'stray',
      'CF-AIG-Cache-TTL': '3600',
      'cf-aig-collect-log': 'true',
      'x-api-key': 'kept',
    });
    withExactGatewayHeaders(headers, cfAigRequestHeaders(RUN_TOKEN));
    const names = [...headers.keys()];
    expect(new Set(names.filter((name) => name.startsWith('cf-aig-')))).toEqual(new Set(CF_AIG_HEADER_NAMES));
    expect(headers.get('cf-aig-collect-log')).toBe('false');
    expect(headers.get('x-api-key')).toBe('kept');
  });

  it('refuses the same SDK override names as setup:check', () => {
    expect([...SDK_ENV_OVERRIDE_NAMES]).toEqual(CLOUDFLARE_SDK_OVERRIDE_NAMES);
  });
});

describe.each(Object.keys(ADAPTERS) as AIProviderType[])('%s adapter with an explicit endpoint', (type) => {
  it('sends to the installation\'s gateway whatever the SDK environment variables say', async () => {
    const Adapter = ADAPTERS[type];
    const request = await firstRequest(new Adapter(MODELS[type], KEYS[type], providerEndpoint(type, GATEWAY_ROUTE)), type);
    expect(request.url).toBe(gatewayRequestUrl(type));
    expect(request.headers).not.toHaveProperty('openai-organization');
    expect(request.headers).not.toHaveProperty('openai-project');
    if (type !== 'openai' && type !== 'openrouter') expect(request.headers).not.toHaveProperty('authorization');
    expect(new Set(Object.keys(request.headers).filter((name) => name.startsWith('cf-aig-')))).toEqual(new Set(CF_AIG_HEADER_NAMES));
  });
});

describe('Cloudflare provider factory', () => {
  it.each([
    ['claude', 'ANTHROPIC_API_KEY'],
    ['openai', 'OPENAI_API_KEY'],
    ['gemini', 'GEMINI_API_KEY'],
    ['openrouter', 'OPENROUTER_API_KEY'],
  ] as const)('refuses a missing %s key instead of reading %s from process.env', (type, envName) => {
    process.env[envName] = `synthetic-process-env-${type}-key`;
    try {
      expect(() => getInterviewProvider(makeStudyConfig({ aiProvider: type, aiModel: MODELS[type] }), { route: GATEWAY_ROUTE }))
        .toThrow(`${envName} is required`);
    } finally {
      delete process.env[envName];
    }
  });

  it('refuses to construct any adapter without a resolved route', () => {
    expect(() => getInterviewProvider(makeStudyConfig({ aiProvider: 'claude', aiModel: MODELS.claude }), { anthropicApiKey: KEYS.claude }))
      .toThrow('The provider route is not configured for this deployment');
  });

  it('builds the adapter on the route\'s gateway endpoint', async () => {
    const provider = getInterviewProvider(
      makeStudyConfig({ aiProvider: 'claude', aiModel: MODELS.claude }),
      { anthropicApiKey: KEYS.claude, route: GATEWAY_ROUTE },
    );
    const request = await firstRequest(provider, 'claude');
    expect(request.url).toBe(gatewayRequestUrl('claude'));
    expect(request.headers['x-api-key']).toBe(KEYS.claude);
    expect(request.headers).not.toHaveProperty('authorization');
  });
});
