// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeProvider } from '@/lib/providers/claude';
import { GeminiProvider } from '@/lib/providers/gemini';
import { OpenAIProvider } from '@/lib/providers/openai';
import { OpenRouterProvider } from '@/lib/providers/openrouter';
import { SYNTHESIS_DEADLINE_MS } from '@/lib/providers/shared';
import type { AIProvider, ProviderExecutionPolicy } from '@/lib/ai';
import type { AIProviderType } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStudyConfig } from '../fixtures/models';

const claudeCreate = vi.hoisted(() => vi.fn());
const openaiCreate = vi.hoisted(() => vi.fn());
const geminiCreate = vi.hoisted(() => vi.fn());
const openrouterSend = vi.hoisted(() => vi.fn());

vi.mock('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    messages = { create: claudeCreate };
  },
}));
vi.mock('openai', () => ({
  default: class MockOpenAI {
    responses = { create: openaiCreate };
  },
}));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    interactions = { create: geminiCreate };
  },
}));
vi.mock('@openrouter/sdk', () => ({
  HTTPClient: class { addHook() { return this; } },
  OpenRouter: class MockOpenRouter {
    chat = { send: openrouterSend };
  },
}));

const synthesis = {
  statedPreferences: [],
  revealedPreferences: [],
  themes: [],
  contradictions: [],
  keyInsights: ['Insight'],
  bottomLine: 'Bottom line.',
};
const text = JSON.stringify(synthesis);
const behavior = { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] };
const history = [{ id: 'm1', role: 'user' as const, content: 'Hello', timestamp: 1 }];
const progress = { questionsAsked: [], total: 1, currentPhase: 'background' as const, isComplete: false };

type Case = {
  provider: AIProviderType;
  model: string;
  make: () => AIProvider;
  mock: ReturnType<typeof vi.fn>;
  /** Index of the per-call request options argument. */
  optionsArg: number;
  /** The per-call options: the deadline, and no SDK retry. */
  options: (deadline: number) => Record<string, unknown>;
  respond: () => void;
};

const cases: Case[] = [
  {
    provider: 'claude',
    model: 'claude-sonnet-5',
    make: () => new ClaudeProvider('claude-sonnet-5', 'sk-ant-test', directEndpoint('claude')),
    mock: claudeCreate,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeout: deadline, maxRetries: 0 }),
    respond: () => claudeCreate.mockResolvedValue({ model: 'claude-sonnet-5-20260901', content: [{ type: 'text', text }] }),
  },
  {
    provider: 'openai',
    model: 'gpt-6.1-sol',
    make: () => new OpenAIProvider('gpt-6.1-sol', 'sk-test', directEndpoint('openai')),
    mock: openaiCreate,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeout: deadline, maxRetries: 0 }),
    respond: () => openaiCreate.mockResolvedValue({ model: 'gpt-6.1-sol-2026-09-01', output_text: text }),
  },
  {
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    make: () => new GeminiProvider('gemini-3.8-flash', 'gemini-test', directEndpoint('gemini')),
    mock: geminiCreate,
    optionsArg: 1,
    options: (deadline) => ({ timeout: deadline, fetchOptions: { signal: expect.any(AbortSignal) }, maxRetries: 0 }),
    respond: () => geminiCreate.mockResolvedValue({ model: 'gemini-3.8-flash-001', output_text: text }),
  },
  {
    provider: 'openrouter',
    model: 'openai/gpt-6.1-sol',
    make: () => new OpenRouterProvider('openai/gpt-6.1-sol', 'or-test', directEndpoint('openrouter')),
    mock: openrouterSend,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeoutMs: deadline, retries: { strategy: 'none' } }),
    respond: () => openrouterSend.mockResolvedValue({
      model: 'openai/gpt-6.1-sol',
      choices: [{ message: { content: text, model: 'openai/gpt-6.1-sol-2026-09-01' } }],
      openrouterMetadata: { attempts: [{ model: 'openai/gpt-6.1-sol', provider: 'OpenAI', status: 200 }] },
    }),
  },
];

beforeEach(() => {
  for (const mock of [claudeCreate, openaiCreate, geminiCreate, openrouterSend]) mock.mockReset();
});

describe.each(cases)('$provider per-call execution policy', (testCase) => {
  const study = () => makeStudyConfig({ aiProvider: testCase.provider, aiModel: testCase.model });

  it('sends synthesis once at the synthesis deadline when no policy is passed, as with an explicit default policy', async () => {
    testCase.respond();
    await testCase.make().synthesizeInterview(history, study(), behavior, null);
    await testCase.make().synthesizeInterview(history, study(), behavior, null, { kind: 'default' });
    expect(testCase.mock).toHaveBeenCalledTimes(2);
    for (const call of testCase.mock.mock.calls) {
      expect(call[testCase.optionsArg]).toStrictEqual(testCase.options(SYNTHESIS_DEADLINE_MS));
    }
  });

  it('applies the explicit deadline under queued-synthesis', async () => {
    testCase.respond();
    const policy: ProviderExecutionPolicy = { kind: 'queued-synthesis', deadlineMs: 45_000 };
    const result = await testCase.make().synthesizeInterview(history, study(), behavior, null, policy);
    expect(testCase.mock).toHaveBeenCalledTimes(1);
    expect(testCase.mock.mock.calls[0][testCase.optionsArg]).toStrictEqual(testCase.options(45_000));
    expect(result.execution.requestedModel).toBe(testCase.model);
  });

  it('never lets a queued deadline exceed the synthesis deadline and rejects an invalid one', async () => {
    testCase.respond();
    await testCase.make().synthesizeInterview(history, study(), behavior, null, {
      kind: 'queued-synthesis',
      deadlineMs: SYNTHESIS_DEADLINE_MS * 5,
    });
    expect(testCase.mock.mock.calls[0][testCase.optionsArg]).toStrictEqual(testCase.options(SYNTHESIS_DEADLINE_MS));
    await expect(testCase.make().synthesizeInterview(history, study(), behavior, null, {
      kind: 'queued-synthesis',
      deadlineMs: 0,
    })).rejects.toThrow(/positive integer deadline/);
    expect(testCase.mock).toHaveBeenCalledTimes(1);
  });

  it('sends participant greeting and interview calls once, with no SDK retry', async () => {
    const provider = testCase.make();
    const config = study();
    const turn = JSON.stringify({ message: 'Tell me more.', questionAddressed: null, phaseTransition: null, profileUpdates: [], shouldConclude: false });
    const reply = (value: string) => {
      if (testCase.provider === 'claude') claudeCreate.mockResolvedValue({ model: testCase.model, content: [{ type: 'text', text: value }] });
      else if (testCase.provider === 'openai') openaiCreate.mockResolvedValue({ model: testCase.model, output_text: value });
      else if (testCase.provider === 'gemini') geminiCreate.mockResolvedValue({ model: testCase.model, output_text: value });
      else openrouterSend.mockResolvedValue({ model: testCase.model, choices: [{ message: { content: value } }] });
    };
    reply('Hello and welcome.');
    await provider.getInterviewGreeting(config);
    reply(turn);
    await provider.generateInterviewResponse(history, config, null, progress, '');
    expect(testCase.mock).toHaveBeenCalledTimes(2);
    for (const call of testCase.mock.mock.calls) {
      const options = call[testCase.optionsArg] as Record<string, unknown>;
      if (testCase.provider === 'openrouter') expect(options.retries).toEqual({ strategy: 'none' });
      else expect(options.maxRetries).toBe(0);
    }
  });
});
