// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenRouterProvider } from '@/lib/providers/openrouter';
import { DEFAULT_OPENROUTER_MODEL } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStudyConfig } from '../fixtures/models';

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

function studyConfig() {
  return makeStudyConfig({ aiProvider: 'openrouter', aiModel: DEFAULT_OPENROUTER_MODEL });
}

function interviewJson() {
  return {
    message: 'Thanks for sharing.',
    questionAddressed: null,
    phaseTransition: null,
    profileUpdates: [],
    shouldConclude: false,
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
    sendMock.mockResolvedValue(completion(JSON.stringify(interviewJson())));
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await provider.generateInterviewResponse(
      [{ id: 'm1', role: 'user', content: 'Hi', timestamp: 1 }],
      studyConfig(),
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    );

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
      jsonSchema: { strict: true, name: 'interview_response' },
    });
    expect(request.chatRequest.responseFormat.jsonSchema.schema.additionalProperties).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('sends reasoning only to a model the picker offers; a custom slug runs at its own default', async () => {
    const custom = 'mistralai/ministral-8b-2512';
    sendMock.mockResolvedValue(completion(JSON.stringify(interviewJson()), { model: custom }));
    const progress = { questionsAsked: [], total: 1, currentPhase: 'background' as const, isComplete: false };
    const turn = (model: string) => new OpenRouterProvider(model, 'or-test', directEndpoint('openrouter'))
      .generateInterviewResponse([], makeStudyConfig({ aiProvider: 'openrouter', aiModel: model, enableReasoning: true }), null, progress, '');

    await turn(custom);
    await turn(DEFAULT_OPENROUTER_MODEL);

    expect(sendMock.mock.calls[0][0].chatRequest).not.toHaveProperty('reasoning');
    expect(sendMock.mock.calls[1][0].chatRequest.reasoning).toEqual({ effort: 'medium' });
  });

  it('applies the same privacy policy to plain-text greetings', async () => {
    sendMock.mockResolvedValue(completion('Welcome!'));
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await expect(provider.getInterviewGreeting(studyConfig())).resolves.toBe('Welcome!');
    expect(sendMock.mock.calls[0][0].chatRequest.provider).toEqual({
      requireParameters: true,
      dataCollection: 'deny',
      zdr: true,
      allowFallbacks: false,
    });
    expect(sendMock.mock.calls[0][0].chatRequest.responseFormat).toBeUndefined();
  });

  it.each([
    ['google/gemini-4-hydrogen', false],
    ['openai/gpt-6-luna', true],
  ])('%s: the wire schema keeps the bound keywords Google rejects = %s', async (model, keepsBounds) => {
    sendMock.mockResolvedValue(completion(JSON.stringify({
      statedPreferences: [], revealedPreferences: [], themes: [], contradictions: [],
      keyInsights: ['Insight'], bottomLine: 'Bottom line.',
    }), { model, provider: 'Upstream' }));

    await new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter')).synthesizeInterview(
      [],
      makeStudyConfig({ aiProvider: 'openrouter', aiModel: model }),
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null,
    );

    const wire = JSON.stringify(sendMock.mock.calls[0][0].chatRequest.responseFormat.jsonSchema.schema);
    expect(/"(?:maxItems|minItems|maxLength|minimum|maximum)":/.test(wire)).toBe(keepsBounds);
    expect(wire).toContain('"additionalProperties":false');
  });

  it.each([
    ['anthropic/claude-haiku-5.5', false],
    ['openai/gpt-6-luna', true],
  ])('%s: a conversation turn keeps the nullable enum Claude rejects = %s', async (model, keepsNullableEnum) => {
    sendMock.mockResolvedValue(completion(JSON.stringify(interviewJson()), { model, provider: 'Upstream' }));

    await new OpenRouterProvider(model, 'or-test', directEndpoint('openrouter')).generateInterviewResponse(
      [],
      makeStudyConfig({ aiProvider: 'openrouter', aiModel: model }),
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    );

    const nullableEnums: unknown[] = [];
    JSON.stringify(sendMock.mock.calls[0][0].chatRequest.responseFormat.jsonSchema.schema, (_key, node) => {
      if (node && Array.isArray(node.type) && node.type.includes('null') && Array.isArray(node.enum)) nullableEnums.push(node);
      return node;
    });
    expect(nullableEnums.length > 0).toBe(keepsNullableEnum);
  });

  it('sends the study\'s own configured model and records requested/resolved model and upstream provider', async () => {
    sendMock.mockResolvedValue(completion(JSON.stringify({
      statedPreferences: [],
      revealedPreferences: [],
      themes: [],
      contradictions: [],
      keyInsights: ['Insight'],
      bottomLine: 'Bottom line.',
    }), { model: 'openai/gpt-5.6-sol-2026-08-01', provider: 'OpenAI' }));
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));
    const studyModel = 'openai/gpt-5.6-researcher-choice';

    const result = await provider.synthesizeInterview(
      [],
      makeStudyConfig({ aiProvider: 'openrouter', aiModel: studyModel }),
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null,
    );

    expect(sendMock.mock.calls[0][0].chatRequest.model).toBe(studyModel);
    expect(result.execution).toEqual({
      aiTransport: 'cloudflare-gateway',
      provider: 'openrouter',
      requestedModel: studyModel,
      model: 'openai/gpt-5.6-sol-2026-08-01',
      routedProvider: 'OpenAI',
    });
  });

  it('fails closed instead of falling back to a default when the study has no explicit model', async () => {
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));
    const config = studyConfig();
    delete config.aiModel;

    await expect(provider.synthesizeInterview(
      [],
      config,
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null,
    )).rejects.toThrow('Study is missing an explicit AI model required for synthesis');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('fails closed when upstream routing metadata is absent', async () => {
    sendMock.mockResolvedValue(completion(JSON.stringify({
      statedPreferences: [],
      revealedPreferences: [],
      themes: [],
      contradictions: [],
      keyInsights: [],
      bottomLine: 'Bottom line.',
    })));
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await expect(provider.synthesizeInterview(
      [],
      studyConfig(),
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null,
    )).rejects.toMatchObject({
      kind: 'invalid-response',
      message: 'OpenRouter response did not identify the upstream provider',
    });
  });

  it('fails once without retrying a rejected strict-schema request', async () => {
    sendMock.mockRejectedValue({ status: 400, name: 'APIError' });
    const provider = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'or-test', directEndpoint('openrouter'));

    await expect(provider.generateInterviewResponse(
      [],
      studyConfig(),
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    )).rejects.toMatchObject({ kind: 'config' });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
