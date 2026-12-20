// @vitest-environment node
//
// Official API thinking levels (`effort.ts` & `catalogTypes.ts`), live `/models`
// capability discovery over Cloudflare AI Gateway (`catalog.ts`), and researcher-
// authenticated `GET /api/providers/models` over `workerRuntime.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as modelsGET } from '@/app/api/providers/models/route';
import {
  CATALOG_CACHE_TTL_MS,
  CATALOG_MAX_RESPONSE_BYTES,
  clearProviderCatalogServerCache,
  discoverProviderCatalog,
  parseAnthropicModelsPayload,
  parseGeminiModelsPayload,
  parseOpenAIModelsPayload,
  parseOpenRouterModelsPayload,
} from '@/lib/providers/catalog';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  fallbackProviderCatalog,
  fetchProviderCatalog,
  resetProviderCatalogCache,
  resolveModelDefaultEffort,
  resolveSupportedEfforts,
} from '@/lib/providers/catalogTypes';
import {
  ANALYSIS_EFFORT,
  INTERVIEW_DEFAULT_EFFORT,
  REASONING_EFFORT_LABELS,
  REASONING_EFFORTS,
  SDK_PROVIDER_EFFORTS,
} from '@/lib/providers/effort';
import { cfAigRequestHeaders } from '@/lib/providers/endpoint';
import type { ResearcherActorOutcome } from '@/lib/researcherActor';
import {
  ADA,
  CLOUDFLARE_ENV,
  ORIGIN,
  analysisQueue,
  clearInvocation,
  installInvocation,
  personFor,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';

const workspace = scriptedWorkspace();
let actorOutcome: ResearcherActorOutcome = { status: 'person', actor: ADA };

function baseEnv(overrides: Record<string, unknown> = {}) {
  return withActorVerifier(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue, ...overrides },
    () => actorOutcome,
  );
}

beforeEach(() => {
  actorOutcome = { status: 'person', actor: ADA };
  clearProviderCatalogServerCache();
  resetProviderCatalogCache();
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(baseEnv(), { kind: 'address', address: '203.0.113.42' });
  workspace.reset();
});

afterEach(() => {
  clearInvocation();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('official thinking levels and client catalog helpers', () => {
  it('exposes the 7 ordered official thinking levels, labels, defaults, and SDK baselines', () => {
    expect(REASONING_EFFORTS).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(REASONING_EFFORT_LABELS).toEqual({
      none: 'None',
      minimal: 'Minimal',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'XHigh',
      max: 'Max',
    });
    expect(INTERVIEW_DEFAULT_EFFORT).toBe('low');
    expect(ANALYSIS_EFFORT).toBe('medium');
    expect(SDK_PROVIDER_EFFORTS).toEqual({
      gemini: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      claude: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      openai: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      openrouter: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    });
  });

  it('resolves supported efforts, coerces unsupported selections cleanly, and builds <ModelEffortField> groups in 1 line', () => {
    const catalog = fallbackProviderCatalog();
    catalog.providers.claude = {
      ...catalog.providers.claude,
      configured: true,
      live: true,
      models: [
        {
          id: 'claude-haiku-4-5',
          label: 'Claude Haiku 4.5',
          supportedEfforts: ['none'],
          live: true,
        },
        {
          id: 'claude-opus-5-5',
          label: 'Claude Opus 5.5',
          desc: 'Highest capability',
          supportedEfforts: ['low', 'medium', 'high', 'max'],
          defaultEffort: 'high',
          live: true,
        },
      ],
    };

    expect(resolveSupportedEfforts(catalog, 'claude', 'claude-haiku-4-5')).toEqual(['none']);
    expect(resolveSupportedEfforts(catalog, 'claude', 'unlisted-claude-model')).toEqual(SDK_PROVIDER_EFFORTS.claude);
    expect(resolveModelDefaultEffort(catalog, 'claude', 'claude-opus-5-5')).toBe('high');

    // Keeps current when supported.
    expect(coerceEffortForModel('medium', ['low', 'medium', 'high'], 'low')).toBe('medium');
    // Prefers provider defaultEffort when current is unsupported.
    expect(coerceEffortForModel('none', ['low', 'medium', 'high', 'max'], 'low', 'high')).toBe('high');
    // Falls back to job default when current and provider default are unavailable.
    expect(coerceEffortForModel('max', ['minimal', 'low', 'medium'], 'low')).toBe('low');
    // Nearest lower supported level when job default is also unsupported.
    expect(coerceEffortForModel('max', ['low', 'high'], 'xhigh')).toBe('high');
    // First supported level when all supported levels are higher than current/default.
    expect(coerceEffortForModel('none', ['medium', 'high'], 'low')).toBe('medium');

    expect(buildEffortOptions(['high', 'none', 'low'])).toEqual([
      { value: 'none', label: 'None' },
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
    ]);

    const groups = buildModelGroupsWithCatalog(catalog);
    expect(groups.map((g) => g.provider)).toEqual(['gemini', 'claude', 'openai', 'openrouter']);
    expect(groups.find((g) => g.provider === 'claude')?.models).toEqual([
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', desc: 'Highest capability' },
    ]);
    expect(buildModelGroupsWithCatalog(null)).toHaveLength(4);
  });

  it('caches fetchProviderCatalog in-tab across calls and does not poison the cache on transient failures', async () => {
    let shouldFail = true;
    const fetchSpy = vi.fn(async () => {
      if (shouldFail) return new Response('Unavailable', { status: 503 });
      return new Response(JSON.stringify(fallbackProviderCatalog()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    expect(await fetchProviderCatalog()).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    shouldFail = false;
    const first = await fetchProviderCatalog();
    const second = await fetchProviderCatalog();
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('live provider /models payload parsers', () => {
  it('parses Anthropic /v1/models capabilities.effort & capabilities.thinking and skips retired models', () => {
    const parsed = parseAnthropicModelsPayload({
      data: [
        {
          id: 'claude-opus-5-5',
          display_name: 'Claude Opus 5.5',
          lifecycle: 'active',
          capabilities: {
            effort: {
              supported: true,
              low: { supported: true },
              medium: { supported: true },
              high: { supported: true },
              xhigh: { supported: true },
              max: { supported: true },
            },
            thinking: {
              supported: true,
              types: { disabled: { supported: false } },
            },
          },
        },
        {
          id: 'claude-haiku-4-5',
          display_name: 'Claude Haiku 4.5',
          lifecycle: 'active',
          capabilities: {
            effort: {
              supported: false,
              low: { supported: false },
              medium: { supported: false },
              high: { supported: false },
              xhigh: null,
              max: { supported: false },
            },
            thinking: {
              supported: false,
              types: { disabled: { supported: true } },
            },
          },
        },
        {
          id: 'claude-3-7-sonnet-budget-only',
          display_name: 'Claude 3.7 Sonnet',
          lifecycle: 'active',
          capabilities: {
            effort: {
              supported: true,
              low: { supported: true },
              medium: { supported: true },
              high: { supported: true },
            },
            thinking: {
              supported: true,
              types: {
                adaptive: { supported: false },
                enabled: { supported: true },
                disabled: { supported: true },
              },
            },
          },
        },
        {
          id: 'claude-3-retired',
          display_name: 'Claude 3 Retired',
          lifecycle: 'retired',
        },
      ],
    });

    expect(parsed).toEqual([
      {
        id: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        supportedEfforts: ['none'],
      },
      {
        id: 'claude-3-7-sonnet-budget-only',
        label: 'Claude 3.7 Sonnet',
        supportedEfforts: ['none'],
      },
    ]);
    expect(parseAnthropicModelsPayload({ error: 'upstream fault' })).toBeNull();
    expect(parseAnthropicModelsPayload({ data: [{ id: 'claude-3-retired', lifecycle: 'retired' }] })).toBeNull();
  });

  it('parses OpenRouter /models in both snake_case wire format and camelCase SDK format', () => {
    const parsed = parseOpenRouterModelsPayload({
      data: [
        {
          id: 'openai/gpt-6.3-astra',
          name: 'OpenAI: GPT-6.3 Astra',
          reasoning: {
            mandatory: false,
            default_effort: 'medium',
            supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'],
          },
        },
        {
          id: 'deepseek/deepseek-r2',
          name: 'DeepSeek R2',
          reasoning: {
            mandatory: true,
            defaultEffort: 'high',
            supportedEfforts: ['high', 'medium', 'low'],
          },
        },
        {
          id: 'mistralai/ministral-8b',
          name: 'Ministral 8B',
          supported_parameters: ['temperature', 'response_format'],
        },
        {
          id: 'qwen/qwq-mandatory-empty',
          name: 'QwQ Mandatory Empty',
          reasoning: {
            mandatory: true,
            supported_efforts: [],
          },
        },
        {
          id: 'anthropic/claude-default-on',
          name: 'Claude Default On',
          reasoning: {
            mandatory: false,
            default_enabled: true,
            supported_efforts: ['low', 'medium', 'high'],
          },
        },
        {
          id: 'openai/o-default-on-with-none',
          name: 'O Default On Explicit None',
          reasoning: {
            mandatory: false,
            default_enabled: true,
            supported_efforts: ['none', 'low', 'medium', 'high'],
          },
        },
        {
          id: 'openrouter/auto',
          name: 'Auto Router',
        },
      ],
    });

    expect(parsed).toEqual([
      {
        id: 'openai/gpt-6.3-astra',
        label: 'OpenAI: GPT-6.3 Astra',
        supportedEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
      },
      {
        id: 'deepseek/deepseek-r2',
        label: 'DeepSeek R2',
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'high',
      },
      {
        id: 'mistralai/ministral-8b',
        label: 'Ministral 8B',
        supportedEfforts: ['none'],
        defaultEffort: 'none',
      },
      {
        id: 'qwen/qwq-mandatory-empty',
        label: 'QwQ Mandatory Empty',
        supportedEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        id: 'anthropic/claude-default-on',
        label: 'Claude Default On',
        supportedEfforts: ['low', 'medium', 'high'],
      },
      {
        id: 'openai/o-default-on-with-none',
        label: 'O Default On Explicit None',
        supportedEfforts: ['none', 'low', 'medium', 'high'],
      },
    ]);
    expect(parseOpenRouterModelsPayload({ error: 'bad payload' })).toBeNull();
    expect(parseOpenRouterModelsPayload({ data: [] })).toBeNull();
  });

  it('parses Gemini /v1beta/models and OpenAI /models, stripping models/ prefixes and skipping non-LLM endpoints', () => {
    expect(
      parseGeminiModelsPayload({
        models: [
          {
            name: 'models/gemini-4-argon',
            displayName: 'Gemini 4 Argon',
            thinking: true,
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-2.0-flash',
            displayName: 'Gemini 2.0 Flash',
            thinking: false,
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/text-embedding-004',
            displayName: 'Text Embedding 004',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      }),
    ).toEqual([
      {
        id: 'gemini-4-argon',
        label: 'Gemini 4 Argon',
        supportedEfforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      },
      {
        id: 'gemini-2.0-flash',
        label: 'Gemini 2.0 Flash',
        supportedEfforts: ['none'],
      },
    ]);

    expect(
      parseOpenAIModelsPayload({
        data: [
          { id: 'gpt-6.4-nova' },
          { id: 'whisper-1' },
          { id: 'text-embedding-3-large' },
          { id: 'gpt-transcribe' },
        ],
      }),
    ).toEqual([
      {
        id: 'gpt-6.4-nova',
        supportedEfforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    ]);
  });
});

describe('discoverProviderCatalog & GET /api/providers/models', () => {
  it('routes configured providers through Cloudflare AI Gateway with exact 6 cf-aig-* headers, caches for 15 min per key digest, and falls back gracefully without leaking keys', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls: Array<{ url: string; headers: Headers }> = [];
    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });
      if (url.includes('/anthropic/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-sonnet-5-5',
                display_name: 'Claude Sonnet 5.5',
                capabilities: {
                  effort: {
                    supported: true,
                    low: { supported: true },
                    medium: { supported: true },
                    high: { supported: true },
                    xhigh: null,
                    max: { supported: false },
                  },
                },
              },
              {
                id: 'claude-mythos-6',
                display_name: 'Claude Mythos 6',
                capabilities: {
                  effort: {
                    supported: true,
                    low: { supported: true },
                    medium: { supported: true },
                    high: { supported: true },
                    xhigh: { supported: true },
                    max: { supported: true },
                  },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/openrouter/models')) {
        return new Response('Upstream error with secret sk-or-leak', { status: 502 });
      }
      if (url.includes('/google-ai-studio/v1beta/models')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', thinking: true }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const env = {
      ...CLOUDFLARE_ENV,
      ANTHROPIC_API_KEY: 'sk-ant-secret-key-1',
      OPENROUTER_API_KEY: 'sk-or-secret-key-1',
      GEMINI_API_KEY: 'gem-secret-key-1',
      OPENAI_API_KEY: '',
    };

    const t0 = 1_800_000_000_000;
    const first = await discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 });
    expect(calls).toHaveLength(3);

    const expectedGatewayHeaders = cfAigRequestHeaders(String(CLOUDFLARE_ENV.CF_AI_GATEWAY_TOKEN));
    for (const call of calls) {
      expect(call.url.startsWith('https://gateway.ai.cloudflare.com/v1/')).toBe(true);
      for (const [header, value] of Object.entries(expectedGatewayHeaders)) {
        expect(call.headers.get(header)).toBe(value);
      }
      const cfAigKeys = [...call.headers.keys()].filter((k) => k.startsWith('cf-aig-')).sort();
      expect(cfAigKeys).toEqual(Object.keys(expectedGatewayHeaders).sort());
    }

    // Claude merged curated description with live capabilities + appended extra live model.
    expect(first.providers.claude.configured).toBe(true);
    expect(first.providers.claude.live).toBe(true);
    expect(first.providers.claude.models.find((m) => m.id === 'claude-sonnet-5-5')).toMatchObject({
      label: 'Claude Sonnet 5.5',
      desc: 'Balanced capability and speed',
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      live: true,
    });
    expect(first.providers.claude.models.find((m) => m.id === 'claude-mythos-6')).toMatchObject({
      label: 'Claude Mythos 6',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      live: true,
    });

    // OpenRouter failed 502 -> graceful static SDK fallback, zero secret leakage in payload.
    expect(first.providers.openrouter.configured).toBe(true);
    expect(first.providers.openrouter.live).toBe(false);
    expect(JSON.stringify(first)).not.toContain('sk-ant-secret');
    expect(JSON.stringify(first)).not.toContain('sk-or-secret');
    expect(JSON.stringify(first)).not.toContain('gem-secret');
    expect(JSON.stringify(first)).not.toContain('sk-or-leak');

    // OpenAI had no key -> unconfigured static baseline, zero fetch made.
    expect(first.providers.openai.configured).toBe(false);
    expect(first.providers.openai.live).toBe(false);

    // Within 15-min TTL: Claude and Gemini hit cache; only failed OpenRouter retries.
    await discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 + CATALOG_CACHE_TTL_MS - 1_000 });
    expect(calls).toHaveLength(4);
    expect(calls[3].url).toContain('/openrouter/models');

    // Rotating the Claude key misses the previous key digest's cache entry immediately.
    await discoverProviderCatalog(
      { ...env, ANTHROPIC_API_KEY: 'sk-ant-secret-key-2' },
      { fetchImpl: fakeFetch, now: t0 + 1_000 },
    );
    expect(calls.filter((c) => c.url.includes('/anthropic/v1/models'))).toHaveLength(2);

    // Rotating CF_AI_GATEWAY_TOKEN misses the previous token digest's cache entry immediately.
    await discoverProviderCatalog(
      { ...env, CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-rotated-999' },
      { fetchImpl: fakeFetch, now: t0 + 2_000 },
    );
    expect(calls.filter((c) => c.url.includes('/anthropic/v1/models'))).toHaveLength(3);

    // Invalid gateway route makes zero outbound network calls.
    const invalidCalls: string[] = [];
    const offline = await discoverProviderCatalog(
      { ...env, CF_AI_GATEWAY_TOKEN: 'short' },
      {
        fetchImpl: (async (u) => {
          invalidCalls.push(String(u));
          return new Response('{}');
        }) as typeof fetch,
      },
    );
    expect(invalidCalls).toEqual([]);
    expect(offline.providers.claude.live).toBe(false);
  });

  it('enforces researcher sign-in and workspace membership on GET /api/providers/models', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const identity = { kind: 'address' as const, address: '203.0.113.42' };
    const singleKeyEnv = {
      ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '',
      OPENROUTER_API_KEY: '',
      OPENAI_API_KEY: 'sk-test-openai',
    };

    actorOutcome = { status: 'unauthenticated' };
    installInvocation(baseEnv(singleKeyEnv), identity);
    const unauth = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(unauth.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();

    actorOutcome = { status: 'service-token' };
    installInvocation(baseEnv(singleKeyEnv), identity);
    const svc = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(svc.status).toBe(403);

    actorOutcome = { status: 'person', actor: ADA };
    installInvocation(baseEnv(singleKeyEnv), identity);
    scriptMethod(workspace, 'whoAmI', () => ({ status: 'unknown' }));
    const outsider = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(outsider.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    scriptMethod(workspace, 'whoAmI', () => ({ status: 'held', reason: 'maintenance' }));
    const held = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(held.status).toBe(503);

    scriptMethod(workspace, 'whoAmI', () => ({
      status: 'person',
      person: personFor(ADA),
      memberships: [],
    }));
    const ok = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toContain('no-store');
    const body = await ok.json();
    expect(body.providers.openai.configured).toBe(true);
    expect(body.providers.openai.live).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses GET /api/providers/models via deploymentNotReadyResponse before touching sign-in, DO, or AI Gateway when deployment is not ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const notReadyEnv = { ...CLOUDFLARE_ENV, PARTICIPANT_TOKEN_SECRET: '' };
    stubEnv(notReadyEnv);
    installInvocation(baseEnv({ PARTICIPANT_TOKEN_SECRET: '' }), { kind: 'address', address: '203.0.113.42' });

    const res = await modelsGET(new Request(`${ORIGIN}/api/providers/models`));
    expect(res.status).toBe(503);
    expect(workspace.calls).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('bounds upstream /models response bodies at 2 MiB, refuses empty/malformed 200 payloads without caching, and coalesces concurrent cold misses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let mode: 'oversized-header' | 'oversized-stream' | 'empty-200' | 'coalesce' = 'oversized-header';
    let releaseCoalesced: (() => void) | null = null;
    let fetchCount = 0;

    const fakeFetch: typeof fetch = vi.fn(async () => {
      fetchCount += 1;
      if (mode === 'oversized-header') {
        return new Response('{"data":[{"id":"gpt-6.2-sol"}]}', {
          status: 200,
          headers: { 'content-length': String(CATALOG_MAX_RESPONSE_BYTES + 1) },
        });
      }
      if (mode === 'oversized-stream') {
        const bigChunk = new Uint8Array(CATALOG_MAX_RESPONSE_BYTES + 64).fill(0x61);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bigChunk);
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (mode === 'empty-200') {
        return new Response(JSON.stringify({ error: 'gateway soft error' }), { status: 200 });
      }
      await new Promise<void>((resolve) => {
        releaseCoalesced = resolve;
      });
      return new Response(JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }] }), { status: 200 });
    });

    const env = {
      ...CLOUDFLARE_ENV,
      ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '',
      OPENROUTER_API_KEY: '',
      OPENAI_API_KEY: 'sk-openai-bounded',
    };
    const t0 = 1_810_000_000_000;

    // 1. Declared Content-Length > 2 MiB -> live: false, uncached.
    const overHeader = await discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 });
    expect(overHeader.providers.openai.live).toBe(false);
    expect(fetchCount).toBe(1);

    // 2. Streamed body > 2 MiB without Content-Length -> live: false, uncached.
    mode = 'oversized-stream';
    const overStream = await discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 + 100 });
    expect(overStream.providers.openai.live).toBe(false);
    expect(fetchCount).toBe(2);

    // 3. HTTP 200 with missing/empty models array -> live: false, uncached!
    mode = 'empty-200';
    const empty200 = await discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 + 200 });
    expect(empty200.providers.openai.live).toBe(false);
    expect(fetchCount).toBe(3);

    // 4. Concurrent cold misses coalesce into a single upstream fetch.
    mode = 'coalesce';
    const p1 = discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 + 300 });
    const p2 = discoverProviderCatalog(env, { fetchImpl: fakeFetch, now: t0 + 300 });
    await vi.waitFor(() => expect(releaseCoalesced).not.toBeNull());
    expect(fetchCount).toBe(4);
    releaseCoalesced!();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.providers.openai.live).toBe(true);
    expect(r2.providers.openai.live).toBe(true);
    expect(fetchCount).toBe(4);
  });
});
