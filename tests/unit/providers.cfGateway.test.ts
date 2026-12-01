// @vitest-environment node

// At the network boundary: the four native adapters, built by the Cloudflare
// provider factory on the Cloudflare AI Gateway route, with the real SDKs. Only
// global fetch is stubbed; it records every request and answers with a
// synthetic provider body. Each call must reach its provider's native gateway
// path, carry the provider's own credential and the exact six cf-aig-* headers,
// be sent once, and report the gateway in its execution provenance.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { interviewerTurn, type AIProvider, type ProviderExecution } from '@/lib/ai';
import type { Execution } from '@/lib/conversation/types';
import { providerFor } from '@/lib/providers';
import { RELEASE } from '@/lib/release';
import { CF_AIG_HEADER_NAMES, type ProviderRoute } from '@/lib/providers/endpoint';
import { ProviderFailure } from '@/lib/providerErrors';
import { followupStudyResponseSchema } from '@/lib/providerSchemas';
import { validateFollowupStudy } from '@/lib/providerValidation';
import { crossCaseFromReply } from '@/lib/reading/crossCase';
import { readingFromReply } from '@/lib/reading/passages';
import { crossCaseResponseSchema, readingResponseSchema } from '@/lib/reading/schemas';
import type { AIProviderType } from '@/types';
import { makeStudyConfig, makeStoredInterview } from '../fixtures/models';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';

const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const GATEWAY_ID = 'oi-example';
const RUN_TOKEN = 'synthetic-ai-gateway-run-token-0123456789';
const ROUTE: ProviderRoute = { accountId: ACCOUNT_ID, gatewayId: GATEWAY_ID, token: RUN_TOKEN };
const BASE = `https://gateway.ai.cloudflare.com/v1/${ACCOUNT_ID}/${GATEWAY_ID}`;

const REQUEST_URL = {
  claude: `${BASE}/anthropic/v1/messages`,
  openai: `${BASE}/openai/responses`,
  gemini: `${BASE}/google-ai-studio/v1beta/interactions`,
  openrouter: `${BASE}/openrouter/chat/completions`,
} satisfies Record<AIProviderType, string>;

const KEYS = {
  claude: 'sk-ant-synthetic-gateway-key',
  openai: 'sk-synthetic-openai-gateway-key',
  gemini: 'synthetic-gemini-gateway-key',
  openrouter: 'sk-or-synthetic-gateway-key',
} satisfies Record<AIProviderType, string>;

const MODELS = {
  claude: { requested: 'claude-sonnet-5', served: 'claude-sonnet-5-20260901' },
  openai: { requested: 'gpt-6.1-sol', served: 'gpt-6.1-sol-2026-09-01' },
  gemini: { requested: 'gemini-3.8-flash', served: 'gemini-3.8-flash-001' },
  openrouter: { requested: 'openai/gpt-6.1-sol', served: 'openai/gpt-6.1-sol-2026-09-01' },
} satisfies Record<AIProviderType, { requested: string; served: string }>;

const PROVIDERS = Object.keys(MODELS) as AIProviderType[];

const PAYLOADS = {
  turn: interviewerReplyText('What was your first week like?'),
  reading: JSON.stringify({
    summary: 'Speed mattered during the first week.',
    passages: [{ turn: 2, quote: 'It was fast.', codeId: null, proposedCode: null, reason: 'Direct statement' }],
  }),
  crossCase: JSON.stringify({
    patterns: [{
      heading: 'Speed',
      centralIdea: 'Participants described rapid pacing.',
      supporting: ['p1'],
      challenging: [],
    }],
    divergences: [],
    limitations: ['What breaks when things move quickly?'],
  }),
  exploration: JSON.stringify({ answer: 'Speed matters with exceptions.', findings: [], limitations: ['Small dataset.'] }),
  followup: JSON.stringify({
    name: 'Follow-up: speed',
    researchQuestion: 'When does speed matter?',
    coreQuestions: ['When is speed most important?'],
  }),
};

type Captured = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> };
let captured: Captured[] = [];
let nextText = PAYLOADS.reading;
let nextStatus = 200;
let nextErrorBody: unknown = null;
let nextServedModel: string | undefined;
const saved: Record<string, string | undefined> = {};
const TOUCHED = ['ANTHROPIC_CUSTOM_HEADERS', 'OPENAI_CUSTOM_HEADERS'];

function successBody(provider: AIProviderType, text: string): unknown {
  return syntheticBody(provider, text, { model: nextServedModel ?? MODELS[provider].served, upstream: 'OpenAI' });
}

beforeAll(() => {
  for (const name of TOUCHED) saved[name] = process.env[name];
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  captured = [];
  nextText = PAYLOADS.reading;
  nextStatus = 200;
  nextErrorBody = null;
  nextServedModel = undefined;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    captured.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers.entries()), body: JSON.parse(await request.text()) });
    if (nextStatus !== 200) {
      return new Response(JSON.stringify(nextErrorBody ?? { error: { type: 'api_error', message: 'synthetic' } }), {
        status: nextStatus,
        headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
      });
    }
    return Response.json(successBody(gatewayProviderOf(request.url), nextText));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of TOUCHED) delete process.env[name];
});

function adapter(provider: AIProviderType, model = MODELS[provider].requested): AIProvider {
  const keys = {
    anthropicApiKey: provider === 'claude' ? KEYS.claude : null,
    openaiApiKey: provider === 'openai' ? KEYS.openai : null,
    geminiApiKey: provider === 'gemini' ? KEYS.gemini : null,
    openrouterApiKey: provider === 'openrouter' ? KEYS.openrouter : null,
    route: ROUTE,
  };
  return providerFor({ provider, model }, keys);
}

function config(provider: AIProviderType) {
  return makeStudyConfig({ aiProvider: provider, aiModel: MODELS[provider].requested });
}

const history = [
  { id: 'm1', role: 'ai' as const, content: 'What was your first week like?', timestamp: 1 },
  { id: 'm2', role: 'user' as const, content: 'It was fast.', timestamp: 2 },
];

const transcriptTurns = [
  { seq: 1, role: 'interviewer' as const, text: 'What was your first week like?' },
  { seq: 2, role: 'participant' as const, text: 'It was fast.' },
];

type Operation = 'turn' | 'reading' | 'cross-case' | 'followup' | 'exploration';

async function run(provider: AIProviderType, operation: Operation): Promise<ProviderExecution | Execution> {
  const p = adapter(provider);
  switch (operation) {
    case 'turn':
      nextText = PAYLOADS.turn;
      return (await interviewerTurn(p, { protocol: makeProtocol(), language: 'en', turns: [], minutesSinceConsent: 0 })).execution;
    case 'reading':
      nextText = PAYLOADS.reading;
      return (await p.structured({
        system: 'System', input: 'Input', schema: readingResponseSchema([]), schemaName: 'interview_reading',
        effort: 'medium', maxOutputTokens: 8_192, deadlineMs: 5_000, operation: 'reading',
      }, (v) => readingFromReply(v, transcriptTurns, []))).execution;
    case 'cross-case':
      nextText = PAYLOADS.crossCase;
      return (await p.structured({
        system: 'System', input: 'Input', schema: crossCaseResponseSchema, schemaName: 'cross_case_reading',
        effort: 'medium', maxOutputTokens: 8_192, deadlineMs: 5_000, operation: 'cross-case',
      }, (v) => crossCaseFromReply(v, new Map([['p1', 'passage-1']])))).execution;
    case 'exploration':
      nextText = PAYLOADS.exploration;
      return (await p.exploreStudy({ question: 'What matters?', studyConfig: config(provider), interviews: [makeStoredInterview({ transcript: history })] })).execution;
    case 'followup':
      nextText = PAYLOADS.followup;
      return (await p.structured({
        system: 'System', input: 'Input', schema: followupStudyResponseSchema, schemaName: 'followup_study',
        effort: 'medium', maxOutputTokens: 2_048, deadlineMs: 30_000, operation: 'followup',
      }, validateFollowupStudy)).execution;
  }
}

function expectGatewayRequest(provider: AIProviderType, request: Captured): void {
  expect(request.method).toBe('POST');
  expect(request.url.split('?')[0]).toBe(REQUEST_URL[provider]);
  const cfAig = Object.keys(request.headers).filter((name) => name.startsWith('cf-aig-'));
  expect(new Set(cfAig)).toEqual(new Set(CF_AIG_HEADER_NAMES));
  expect(cfAig).toHaveLength(CF_AIG_HEADER_NAMES.length);
  expect(request.headers).toMatchObject({
    'cf-aig-authorization': `Bearer ${RUN_TOKEN}`,
    'cf-aig-collect-log': 'false',
    'cf-aig-collect-log-payload': 'false',
    'cf-aig-skip-cache': 'true',
    'cf-aig-max-attempts': '1',
    'cf-aig-no-wholesale': 'true',
  });
  switch (provider) {
    case 'claude':
      expect(request.headers['x-api-key']).toBe(KEYS.claude);
      expect(request.headers).not.toHaveProperty('authorization');
      break;
    case 'gemini':
      expect(request.headers['x-goog-api-key']).toBe(KEYS.gemini);
      expect(request.headers).not.toHaveProperty('authorization');
      break;
    case 'openai':
      expect(request.headers.authorization).toBe(`Bearer ${KEYS.openai}`);
      break;
    case 'openrouter':
      expect(request.headers.authorization).toBe(`Bearer ${KEYS.openrouter}`);
      break;
  }
  expect(Object.entries(request.headers).filter(([, value]) => value.includes(RUN_TOKEN)).map(([name]) => name))
    .toEqual(['cf-aig-authorization']);
}

const ALL_OPERATIONS: Operation[] = ['turn', 'reading', 'cross-case', 'followup', 'exploration'];

describe.each(PROVIDERS)('%s through Cloudflare AI Gateway', (provider) => {
  it.each<Operation>(ALL_OPERATIONS)(
    '%s: one request to the native gateway path with the provider key and exactly the six cf-aig headers',
    async (operation) => {
      const execution = await run(provider, operation);

      expect(captured).toHaveLength(1);
      expectGatewayRequest(provider, captured[0]);
      if ('release' in execution) {
        expect(execution).toEqual({
          release: RELEASE,
          model: MODELS[provider].served,
          routedProvider: provider === 'openrouter' ? 'OpenAI' : null,
        });
      } else {
        expect(execution).toMatchObject({
          provider,
          requestedModel: MODELS[provider].requested,
          model: MODELS[provider].served,
          aiTransport: 'cloudflare-gateway',
        });
        if (provider === 'openrouter') expect(execution.routedProvider).toBe('OpenAI');
        else expect(execution).not.toHaveProperty('routedProvider');
      }
    },
  );

  it('queued reading: a gateway 500 is one request and an uncertain (unavailable) failure, never a retry', async () => {
    nextStatus = 500;
    const outcome = run(provider, 'reading');

    await expect(outcome).rejects.toBeInstanceOf(ProviderFailure);
    await expect(outcome).rejects.toMatchObject({ kind: 'unavailable' });
    expect(captured).toHaveLength(1);
    expectGatewayRequest(provider, captured[0]);
  });

  it('a 401 AiGatewayError is a known configuration failure, sent once, logged with origin gateway only', async () => {
    nextStatus = 401;
    nextErrorBody = {
      success: false,
      name: 'AiGatewayError',
      httpCode: 401,
      internalCode: 2009,
      message: 'Unauthorized',
    };
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => { logged.push(String(line)); });

    const outcome = run(provider, 'reading');

    await expect(outcome).rejects.toMatchObject({ kind: 'config' });
    expect(captured).toHaveLength(1);
    const failure = logged.map((line) => JSON.parse(line)).find((entry) => entry.event === 'provider.failure');
    expect(failure).toMatchObject({ provider, operation: 'reading', status: 401, origin: 'gateway' });
    expect(Object.keys(failure).sort()).toEqual(['errorType', 'event', 'operation', 'origin', 'provider', 'status', 'ts']);
    expect(logged.join('\n')).not.toMatch(/Unauthorized|2009|synthetic-ai-gateway-run-token/);
  });
});

describe('new native model parameters through Cloudflare AI Gateway', () => {
  it.each([
    ['claude', 'claude-sonnet-5-5'],
    ['openai', 'gpt-6.1-sol'],
  ] as const)('%s %s serializes compatible parameters with exactly six headers', async (provider, model) => {
    nextServedModel = `${model}-synthetic-snapshot`;
    nextText = PAYLOADS.reading;
    const result = await adapter(provider, model).structured({
      system: 'System', input: 'Input', schema: readingResponseSchema([]), schemaName: 'interview_reading',
      effort: 'medium', maxOutputTokens: 8_192, deadlineMs: 5_000, operation: 'reading',
    }, (v) => readingFromReply(v, transcriptTurns, []));

    expect(captured).toHaveLength(1);
    expectGatewayRequest(provider, captured[0]);
    expect(captured[0].body.model).toBe(model);
    expect(captured[0].body).not.toHaveProperty('tools');
    expect(captured[0].body).not.toHaveProperty('tool_choice');
    expect(captured[0].body).not.toHaveProperty('temperature');
    expect(captured[0].body).not.toHaveProperty('top_p');
    if (provider === 'claude') {
      expect(captured[0].body.thinking).toEqual({ type: 'adaptive', display: 'omitted' });
      expect(captured[0].body.output_config).toMatchObject({ effort: 'medium', format: { type: 'json_schema', schema: { additionalProperties: false } } });
    } else {
      expect(captured[0].body.reasoning).toEqual({ effort: 'medium' });
      expect(captured[0].body.store).toBe(false);
      expect(captured[0].body.text).toMatchObject({ format: { type: 'json_schema', strict: true } });
    }
    expect(result.execution).toEqual({ release: RELEASE, model: nextServedModel, routedProvider: null });
  });
});

describe('header set is exact whatever the SDK environment says', () => {
  it.each([
    ['claude', 'ANTHROPIC_CUSTOM_HEADERS'],
    ['openai', 'OPENAI_CUSTOM_HEADERS'],
  ] as const)('%s: %s cannot add cf-aig-cache-key or turn logging back on', async (provider, envName) => {
    process.env[envName] = 'cf-aig-cache-key: stray\ncf-aig-collect-log: true\ncf-aig-cache-ttl: 3600';

    await run(provider, 'reading');

    expect(captured).toHaveLength(1);
    expectGatewayRequest(provider, captured[0]);
    expect(captured[0].headers).not.toHaveProperty('cf-aig-cache-key');
    expect(captured[0].headers['cf-aig-collect-log']).toBe('false');
  });
});

type FirstFailure = '503' | 'connection';

function failFirstRequest(failure: FirstFailure, answer: (url: string) => AIProviderType): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    captured.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers.entries()), body: JSON.parse(await request.text()) });
    if (captured.length === 1) {
      if (failure === 'connection') throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ error: { type: 'overloaded_error', message: 'synthetic' } }), {
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
      });
    }
    return Response.json(successBody(answer(request.url), nextText));
  }));
}

describe.each(PROVIDERS)('%s: no SDK retry through the Cloudflare AI Gateway', (provider) => {
  it.each(ALL_OPERATIONS.flatMap((operation) => (['503', 'connection'] as const).map((failure) => [operation, failure] as const)))(
    '%s after a %s failure: exactly one request and a failure, never a second attempt',
    async (operation, failure) => {
      failFirstRequest(failure, gatewayProviderOf);

      await expect(run(provider, operation)).rejects.toBeInstanceOf(ProviderFailure);

      expect(captured).toHaveLength(1);
      expectGatewayRequest(provider, captured[0]);
    },
  );
});
