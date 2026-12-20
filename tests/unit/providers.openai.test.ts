// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from '@/lib/providers/openai';
import { RELEASE } from '@/lib/release';
import { followupStudyResponseSchema, interviewerReplySchema } from '@/lib/providerSchemas';
import { validateFollowupStudy, validateInterviewerReply } from '@/lib/providerValidation';
import { ProviderFailure } from '@/lib/providerErrors';
import type { ReasoningEffort } from '@/lib/providers/effort';
import { REASONING_EFFORTS } from '@/lib/providers/effort';
import { DEFAULT_OPENAI_MODEL } from '@/types';
import { directEndpoint } from './directEndpoint';

const createMock = vi.hoisted(() => vi.fn());
const clientCtorMock = vi.hoisted(() => vi.fn());

vi.mock('openai', () => {
  class MockOpenAI {
    responses = {
      create: createMock,
    };
    constructor(...args: unknown[]) {
      clientCtorMock(...args);
    }
  }
  return { default: MockOpenAI };
});

function replyJson() {
  return {
    next: 'continue',
    text: 'Tell me about your role.',
    asks: 'role',
    covered: ['opening'],
    revisit: [],
    profile: [{ fieldId: 'role', value: 'Engineer', status: 'extracted' }],
  };
}

function response(content: string, model = 'gpt-5.6-sol') {
  return {
    output_text: content,
    model,
  };
}

function runTurn(provider: OpenAIProvider, effort: ReasoningEffort = 'low', input = 'PARTICIPANT: Hi\n\nINTERVIEWER: Hello!') {
  return provider.structured({
    system: 'System instructions.',
    input,
    schema: interviewerReplySchema,
    schemaName: 'interviewer_reply',
    effort,
    maxOutputTokens: 4_096,
    deadlineMs: 30_000,
    operation: 'interviewer-turn',
  }, validateInterviewerReply);
}

beforeEach(() => {
  createMock.mockReset();
  clientCtorMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OpenAIProvider', () => {
  it('constructs a first-party OpenAI client with the provided key', () => {
    new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));
    expect(clientCtorMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-test' }));
  });

  it('sends the constructor model, never OPENAI_MODEL', async () => {
    vi.stubEnv('OPENAI_MODEL', DEFAULT_OPENAI_MODEL);
    const provider = new OpenAIProvider('gpt-6-luna', 'sk-test', directEndpoint('openai'));
    createMock.mockResolvedValue(response(JSON.stringify(replyJson()), 'gpt-6-luna'));
    await runTurn(provider);
    expect(createMock.mock.calls[0][0].model).toBe('gpt-6-luna');
  });

  it('refuses an empty key instead of falling back to env', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env');
    expect(() => new OpenAIProvider(DEFAULT_OPENAI_MODEL, '', directEndpoint('openai'))).toThrow('OPENAI_API_KEY is required');
  });

  it('generates a structured interviewer reply with strict json_schema via the Responses API', async () => {
    createMock.mockResolvedValue(response(JSON.stringify(replyJson())));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await runTurn(provider);

    expect(result.value.text).toBe('Tell me about your role.');
    const body = createMock.mock.calls[0][0];
    expect(body.model).toBe(DEFAULT_OPENAI_MODEL);
    expect(body.max_output_tokens).toBe(4_096);
    expect(body.store).toBe(false);
    expect(body.text.format.type).toBe('json_schema');
    expect(body.text.format.strict).toBe(true);
    const schema = body.text.format.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['next', 'text', 'asks', 'covered', 'revisit', 'profile']);
    expect(schema.properties.asks.type).toEqual(['string', 'null']);
    expect(schema.properties.profile.items.additionalProperties).toBe(false);
    expect(body.input).toContain('PARTICIPANT: Hi');
    expect(body.input).toContain('INTERVIEWER: Hello!');
  });

  it('sends all official reasoning efforts directly without sampling overrides', async () => {
    createMock.mockResolvedValue(response(JSON.stringify(replyJson())));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    for (const [index, effort] of REASONING_EFFORTS.entries()) {
      await runTurn(provider, effort);
      expect(createMock.mock.calls[index][0].reasoning).toEqual({ effort });
    }
  });

  it.each(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna'])('%s gets the requested effort without sampling overrides', async (model) => {
    createMock.mockResolvedValue(response(JSON.stringify(replyJson()), model));
    const provider = new OpenAIProvider(model, 'sk-test', directEndpoint('openai'));
    await runTurn(provider, 'low');

    expect(createMock).toHaveBeenCalledTimes(1);
    const body = createMock.mock.calls[0][0];
    expect(body.model).toBe(model);
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
    expect(body).not.toHaveProperty('tools');
    expect(body.text.format.strict).toBe(true);
  });

  it.each([
    'What did you mean by the closing } in your example?',
    'How did you use [draft] and an opening { in that note?',
    'You wrote "the } belongs here"; could you explain?',
    'The path ends with a backslash \\, followed by }; what happened?',
    'Could you explain the snippet ```json {"role":"editor"} ``` you mentioned?',
  ])('preserves quoted research content in structured responses: %s', async (text) => {
    createMock.mockResolvedValue(response(JSON.stringify({ ...replyJson(), text })));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await runTurn(provider);
    expect(result.value.text).toBe(text);
  });

  it('removes outer response prose and fences without changing embedded markdown', async () => {
    const text = 'What did the ```json {"value":"}"} ``` snippet mean to you?';
    const payload = JSON.stringify({ ...replyJson(), text });
    createMock.mockResolvedValue(response(`Here is the response:\n\`\`\`json\n${payload}\n\`\`\`\nEnd of response.`));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await runTurn(provider);
    expect(result.value.text).toBe(text);
  });

  it.each([
    JSON.stringify(replyJson()).slice(0, -1),
    `${JSON.stringify(replyJson()).slice(0, -1)}]`,
    '{"text": 42}',
  ])('rejects truncated, mismatched, or malformed structured JSON: %s', async (payload) => {
    createMock.mockResolvedValue(response(payload));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(runTurn(provider)).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('records execution provenance with the served model snapshot', async () => {
    createMock.mockResolvedValue(response(JSON.stringify({
      name: 'Follow-up',
      researchQuestion: 'Why?',
      coreQuestions: ['How?'],
    }), 'gpt-5.6-sol'));
    const studyModel = 'gpt-5.6-researcher-choice';
    const provider = new OpenAIProvider(studyModel, 'sk-test', directEndpoint('openai'));

    const result = await provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 8_192,
      deadlineMs: 45_000,
      operation: 'followup',
    }, validateFollowupStudy);

    expect(result.value.name).toBe('Follow-up');
    expect(result.execution).toEqual({
      release: RELEASE,
      model: 'gpt-5.6-sol',
      routedProvider: null,
    });
    expect(createMock.mock.calls[0][0].model).toBe(studyModel);
    expect(createMock.mock.calls[0][0].max_output_tokens).toBe(8_192);
  });

  it('classifies provider HTTP rejections as configuration errors and empty output as ProviderFailure', async () => {
    createMock.mockRejectedValue({ status: 401, name: 'AuthenticationError' });
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));
    await expect(runTurn(provider)).rejects.toMatchObject({ kind: 'config' });

    createMock.mockResolvedValue({ output_text: '', model: 'gpt-5.6-terra' });
    await expect(runTurn(provider)).rejects.toBeInstanceOf(ProviderFailure);
  });
});
