// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeProvider } from '@/lib/providers/claude';
import { GeminiProvider } from '@/lib/providers/gemini';
import { OpenAIProvider } from '@/lib/providers/openai';
import { OpenRouterProvider } from '@/lib/providers/openrouter';
import { execution, SYNTHESIS_DEADLINE_MS } from '@/lib/providers/shared';
import { followupStudyResponseSchema, interviewerReplySchema } from '@/lib/providerSchemas';
import { validateFollowupStudy, validateInterviewerReply } from '@/lib/providerValidation';
import type { AIProvider } from '@/lib/ai';
import type { AIProviderType } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStoredInterview, makeStudyConfig } from '../fixtures/models';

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

const explorationPayload = {
  answer: 'A synthetic answer.',
  findings: [],
  limitations: ['Small sample.'],
};
const explorationText = JSON.stringify(explorationPayload);

type Case = {
  provider: AIProviderType;
  model: string;
  make: () => AIProvider;
  mock: ReturnType<typeof vi.fn>;
  optionsArg: number;
  options: (deadline: number) => Record<string, unknown>;
  respond: (value?: string) => void;
};

const cases: Case[] = [
  {
    provider: 'claude',
    model: 'claude-sonnet-5',
    make: () => new ClaudeProvider('claude-sonnet-5', 'sk-ant-test', directEndpoint('claude')),
    mock: claudeCreate,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeout: deadline, maxRetries: 0 }),
    respond: (value = explorationText) => claudeCreate.mockResolvedValue({ model: 'claude-sonnet-5-20260901', content: [{ type: 'text', text: value }] }),
  },
  {
    provider: 'openai',
    model: 'gpt-6.1-sol',
    make: () => new OpenAIProvider('gpt-6.1-sol', 'sk-test', directEndpoint('openai')),
    mock: openaiCreate,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeout: deadline, maxRetries: 0 }),
    respond: (value = explorationText) => openaiCreate.mockResolvedValue({ model: 'gpt-6.1-sol-2026-09-01', output_text: value }),
  },
  {
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    make: () => new GeminiProvider('gemini-3.8-flash', 'gemini-test', directEndpoint('gemini')),
    mock: geminiCreate,
    optionsArg: 1,
    options: (deadline) => ({ timeout: deadline, fetchOptions: { signal: expect.any(AbortSignal) }, query: { key: 'gemini-test' }, maxRetries: 0 }),
    respond: (value = explorationText) => geminiCreate.mockResolvedValue({ model: 'gemini-3.8-flash-001', output_text: value }),
  },
  {
    provider: 'openrouter',
    model: 'openai/gpt-6.1-sol',
    make: () => new OpenRouterProvider('openai/gpt-6.1-sol', 'or-test', directEndpoint('openrouter')),
    mock: openrouterSend,
    optionsArg: 1,
    options: (deadline) => ({ signal: expect.any(AbortSignal), timeoutMs: deadline, retries: { strategy: 'none' } }),
    respond: (value = explorationText) => openrouterSend.mockResolvedValue({
      model: 'openai/gpt-6.1-sol',
      choices: [{ message: { content: value, model: 'openai/gpt-6.1-sol-2026-09-01' } }],
      openrouterMetadata: { attempts: [{ model: 'openai/gpt-6.1-sol', provider: 'OpenAI', status: 200 }] },
    }),
  },
];

beforeEach(() => {
  for (const mock of [claudeCreate, openaiCreate, geminiCreate, openrouterSend]) mock.mockReset();
});

describe.each(cases)('$provider per-call deadline and attempts', (testCase) => {
  const study = () => makeStudyConfig({ aiProvider: testCase.provider, aiModel: testCase.model });
  const interview = () => makeStoredInterview({ studyId: 'study-1', collectionConfig: study() });

  it('sends exploration once at the synthesis deadline when no deadline is passed', async () => {
    testCase.respond();
    await testCase.make().exploreStudy({ question: 'Why?', studyConfig: study(), interviews: [interview()] });
    expect(testCase.mock).toHaveBeenCalledTimes(1);
    expect(testCase.mock.mock.calls[0][testCase.optionsArg]).toStrictEqual(testCase.options(SYNTHESIS_DEADLINE_MS));
  });

  it('applies an explicit deadline and caps any larger deadline at SYNTHESIS_DEADLINE_MS', async () => {
    testCase.respond();
    const result = await testCase.make().exploreStudy({ question: 'Why?', studyConfig: study(), interviews: [interview()] }, 45_000);
    expect(testCase.mock).toHaveBeenCalledTimes(1);
    expect(testCase.mock.mock.calls[0][testCase.optionsArg]).toStrictEqual(testCase.options(45_000));
    expect(result.execution.requestedModel).toBe(testCase.model);

    await testCase.make().exploreStudy({ question: 'Why?', studyConfig: study(), interviews: [interview()] }, SYNTHESIS_DEADLINE_MS * 5);
    expect(testCase.mock.mock.calls[1][testCase.optionsArg]).toStrictEqual(testCase.options(SYNTHESIS_DEADLINE_MS));

    await expect(testCase.make().exploreStudy({ question: 'Why?', studyConfig: study(), interviews: [interview()] }, 0))
      .rejects.toThrow(/positive integer/);
  });

  it('sends structured interviewer and analysis calls once with maxRetries=0 / strategy=none', async () => {
    const provider = testCase.make();
    testCase.respond(JSON.stringify({ next: 'continue', text: 'Tell me more.', asks: null, covered: [], revisit: [], profile: [] }));
    await provider.structured({
      system: 'System',
      input: 'Input',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort: 'low',
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply);

    testCase.respond(JSON.stringify({ name: 'Follow-up', researchQuestion: 'Why?', coreQuestions: ['How?'] }));
    await provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 45_000,
      operation: 'followup',
    }, validateFollowupStudy);

    expect(testCase.mock).toHaveBeenCalledTimes(2);
    expect(testCase.mock.mock.calls[0][testCase.optionsArg]).toStrictEqual(testCase.options(30_000));
    expect(testCase.mock.mock.calls[1][testCase.optionsArg]).toStrictEqual(testCase.options(45_000));
  });
});

describe('execution provenance', () => {
  it('records a reported model and route of up to 200 characters and refuses a longer one as an invalid response', () => {
    const at = 'm'.repeat(200);
    expect(execution('openrouter', 'openai/gpt-6.1-sol', ` ${at} `, at))
      .toEqual({ provider: 'openrouter', requestedModel: 'openai/gpt-6.1-sol', model: at, routedProvider: at, aiTransport: 'cloudflare-gateway' });
    expect(() => execution('gemini', 'gemini-4', 'm'.repeat(201))).toThrow(/too long to record/);
    expect(() => execution('openrouter', 'openai/gpt-6.1-sol', 'served', 'r'.repeat(201))).toThrow(/too long to record/);
  });
});
