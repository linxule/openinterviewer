// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenRouterProvider } from '@/lib/providers/openrouter';
import { RELEASE } from '@/lib/release';
import { followupStudyResponseSchema, interviewerReplySchema } from '@/lib/providerSchemas';
import { validateFollowupStudy, validateInterviewerReply } from '@/lib/providerValidation';
import type { ReasoningEffort } from '@/lib/providers/effort';
import { DEFAULT_OPENROUTER_MODEL } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStoredInterview, makeStudyConfig } from '../fixtures/models';

const sendMock = vi.hoisted(() => vi.fn());
const clientCtorMock = vi.hoisted(() => vi.fn());

vi.mock('@openrouter/sdk', () => ({
  HTTPClient: class { addHook() { return this; } },
  OpenRouter: class MockOpenRouter {
    chat = { send: sendMock };
    constructor(...args: unknown[]) {
      clientCtorMock(...args);
    }
  },
}));

function replyJson() {
  return {
    next: 'continue',
    text: 'Thanks for sharing.',
    asks: null,
    covered: [],
    revisit: [],
    profile: [],
  };
}

function completion(content: string, options?: { model?: string; provider?: string }) {
  const model = options?.model || 'openai/gpt-5.6-sol';
  return {
    choices: [{ message: { content, model } }],
    model,
    openrouterMetadata: options?.provider
      ? { attempts: [{ model, provider: options.provider, status: 200 }] }
      : undefined,
  };
}

function runTurn(provider: OpenRouterProvider, effort: ReasoningEffort = 'low', schema = interviewerReplySchema) {
  return provider.structured({
    system: 'System',
    input: 'Hi',
    schema,
    schemaName: 'interviewer_reply',
    effort,
    maxOutputTokens: 4_096,
    deadlineMs: 30_000,
    operation: 'interviewer-turn',
  }, validateInterviewerReply);
}

beforeEach(() => {
  sendMock.mockReset();
  clientCtorMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OpenRouterProvider', () => {
  it('uses the official OpenRouter SDK and refuses an empty key instead of falling back to env', () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'or-env');
    expect(() => new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, '', directEndpoint('openrouter'))).toThrow('OPENROUTER_API_KEY is required');

    new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));
    expect(clientCtorMock).toHaveBeenCalledWith({
      apiKey: 'or-test',
      appTitle: 'OpenInterviewer',
      serverURL: 'https://openrouter.ai/api/v1',
      httpClient: expect.anything(),
    });
  });

  it('constructs for a custom provider/model slug; the slug rule is checked when the study is saved', () => {
    expect(() => new OpenRouterProvider('qwen/qwen3.6-plus', 'or-test', directEndpoint('openrouter'))).not.toThrow();
  });

  it('sends strict schema and privacy-constrained routing on the stable chat API', async () => {
    sendMock.mockResolvedValue(completion(JSON.stringify(replyJson()), { provider: 'OpenAI' }));
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await runTurn(provider, 'low');

    const request = sendMock.mock.calls[0][0];
    expect(request.xOpenRouterMetadata).toBe('enabled');
    expect(request.chatRequest.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(request.chatRequest.stream).toBe(false);
    expect(request.chatRequest.reasoning).toEqual({ effort: 'low' });
    expect(request.chatRequest.provider).toEqual({
      requireParameters: true,
      dataCollection: 'deny',
      zdr: true,
      allowFallbacks: false,
    });
    expect(request.chatRequest.responseFormat).toMatchObject({
      type: 'json_schema',
      jsonSchema: { strict: true, name: 'interviewer_reply' },
    });
    expect(request.chatRequest.responseFormat.jsonSchema.schema.additionalProperties).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('sends reasoning for any listed or custom model slug when effort is not none, and omits reasoning for none', async () => {
    const custom = 'mistralai/ministral-8b-2512';
    sendMock.mockResolvedValue(completion(JSON.stringify(replyJson()), { model: custom, provider: 'Mistral' }));

    await runTurn(new OpenRouterProvider(custom, 'or-test', directEndpoint('openrouter')), 'high');
    await runTurn(new OpenRouterProvider(custom, 'or-test', directEndpoint('openrouter')), 'none');
    await runTurn(new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter')), 'none');
    await runTurn(new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter')), 'xhigh');

    expect(sendMock.mock.calls[0][0].chatRequest.reasoning).toEqual({ effort: 'high' });
    expect(sendMock.mock.calls[1][0].chatRequest).not.toHaveProperty('reasoning');
    expect(sendMock.mock.calls[2][0].chatRequest).not.toHaveProperty('reasoning');
    expect(sendMock.mock.calls[3][0].chatRequest.reasoning).toEqual({ effort: 'xhigh' });
  });

  it.each([
    ['google/gemini-4-hydrogen', false],
    ['openai/gpt-6-luna', true],
  ])('%s: the wire schema keeps the bound keywords Google rejects = %s', async (model, keepsBounds) => {
    sendMock.mockResolvedValue(completion(JSON.stringify({
      name: 'Follow-up', researchQuestion: 'Why?', coreQuestions: ['How?'],
    }), { model, provider: 'Upstream' }));

    await new OpenRouterProvider(model, 'or-test', directEndpoint('openrouter')).structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 30_000,
      operation: 'followup',
    }, validateFollowupStudy);

    const wire = JSON.stringify(sendMock.mock.calls[0][0].chatRequest.responseFormat.jsonSchema.schema);
    expect(/"(?:maxItems|minItems|maxLength|minimum|maximum)":/.test(wire)).toBe(keepsBounds);
    expect(wire).toContain('"additionalProperties":false');
  });

  it.each([
    ['anthropic/claude-haiku-5.5', false],
    ['openai/gpt-6-luna', true],
  ])('%s: wire schema keeps nullable enums Claude rejects = %s', async (model, keepsNullableEnum) => {
    sendMock.mockResolvedValue(completion(JSON.stringify({ code: null }), { model, provider: 'Upstream' }));
    const schemaWithNullableEnum = {
      type: 'object',
      additionalProperties: false,
      properties: { code: { type: ['string', 'null'], enum: ['a', 'b', null] } },
      required: ['code'],
    };

    await new OpenRouterProvider(model, 'or-test', directEndpoint('openrouter')).structured({
      system: 'System',
      input: 'Input',
      schema: schemaWithNullableEnum,
      schemaName: 'nullable_enum_test',
      effort: 'low',
      maxOutputTokens: 512,
      deadlineMs: 30_000,
      operation: 'test',
    }, (v) => v);

    const nullableEnums: unknown[] = [];
    JSON.stringify(sendMock.mock.calls[0][0].chatRequest.responseFormat.jsonSchema.schema, (_key, node) => {
      if (node && Array.isArray(node.type) && node.type.includes('null') && Array.isArray(node.enum)) nullableEnums.push(node);
      return node;
    });
    expect(nullableEnums.length > 0).toBe(keepsNullableEnum);
  });

  it('sends the study\'s own configured model and records served model and upstream provider on structured and exploreStudy', async () => {
    const studyModel = 'openai/gpt-5.6-researcher-choice';
    const provider = new OpenRouterProvider(studyModel, 'or-test', directEndpoint('openrouter'));

    sendMock.mockResolvedValue(completion(JSON.stringify({
      name: 'Follow-up', researchQuestion: 'Why?', coreQuestions: ['How?'],
    }), { model: 'openai/gpt-5.6-sol-2026-08-01', provider: 'OpenAI' }));
    const structured = await provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 45_000,
      operation: 'followup',
    }, validateFollowupStudy);
    expect(sendMock.mock.calls[0][0].chatRequest.model).toBe(studyModel);
    expect(structured.execution).toEqual({
      release: RELEASE,
      model: 'openai/gpt-5.6-sol-2026-08-01',
      routedProvider: 'OpenAI',
    });

    const config = makeStudyConfig({ aiProvider: 'openrouter', aiModel: studyModel });
    const interview = makeStoredInterview({ studyId: config.id, collectionConfig: config });
    sendMock.mockResolvedValue(completion(JSON.stringify({
      answer: 'A synthetic answer.', findings: [], limitations: ['One interview.'],
    }), { model: 'openai/gpt-5.6-sol-2026-08-01', provider: 'OpenAI' }));
    const explored = await provider.exploreStudy({ question: 'Why?', studyConfig: config, interviews: [interview] });
    expect(explored.execution).toEqual({
      aiTransport: 'cloudflare-gateway',
      provider: 'openrouter',
      requestedModel: studyModel,
      model: 'openai/gpt-5.6-sol-2026-08-01',
      routedProvider: 'OpenAI',
    });
  });

  it('fails closed on exploreStudy when upstream routing metadata is absent', async () => {
    sendMock.mockResolvedValue(completion(JSON.stringify({
      answer: 'A synthetic answer.', findings: [], limitations: ['One interview.'],
    })));
    const config = makeStudyConfig({ aiProvider: 'openrouter', aiModel: DEFAULT_OPENROUTER_MODEL });
    const interview = makeStoredInterview({ studyId: config.id, collectionConfig: config });
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await expect(provider.exploreStudy({ question: 'Why?', studyConfig: config, interviews: [interview] })).rejects.toMatchObject({
      kind: 'invalid-response',
      message: 'OpenRouter response did not identify the upstream provider',
    });
  });

  it('fails once without retrying a rejected strict-schema request', async () => {
    sendMock.mockRejectedValue({ status: 400, name: 'APIError' });
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await expect(runTurn(provider)).rejects.toMatchObject({ kind: 'config' });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
