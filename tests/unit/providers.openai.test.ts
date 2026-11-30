// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from '@/lib/providers/openai';
import { ProviderFailure } from '@/lib/providerErrors';
import { DEFAULT_OPENAI_MODEL } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStudyConfig } from '../fixtures/models';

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

function studyConfig() {
  return makeStudyConfig({ aiProvider: 'openai', aiModel: DEFAULT_OPENAI_MODEL });
}

function interviewJson() {
  return {
    message: 'Tell me about your role.',
    questionAddressed: 0,
    phaseTransition: null,
    profileUpdates: [{ fieldId: 'role', value: 'Engineer', status: 'extracted' }],
    shouldConclude: false,
  };
}

function response(content: string, model = 'gpt-5.6-sol') {
  return {
    output_text: content,
    model,
  };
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

  it('sends the constructor model, never OPENAI_MODEL', () => {
    vi.stubEnv('OPENAI_MODEL', DEFAULT_OPENAI_MODEL);
    const provider = new OpenAIProvider('gpt-6-luna', 'sk-test', directEndpoint('openai'));
    createMock.mockResolvedValue(response('Welcome!', 'gpt-6-luna'));
    return provider.getInterviewGreeting(studyConfig()).then(() => {
      expect(createMock.mock.calls[0][0].model).toBe('gpt-6-luna');
    });
  });

  it('refuses an empty key instead of falling back to env', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env');
    expect(() => new OpenAIProvider(DEFAULT_OPENAI_MODEL, '', directEndpoint('openai'))).toThrow('OPENAI_API_KEY is required');
  });

  it('generates a structured interview response with strict json_schema via the Responses API', async () => {
    createMock.mockResolvedValue(response(JSON.stringify(interviewJson())));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await provider.generateInterviewResponse(
      [
        { id: 'm1', role: 'user', content: 'Hi', timestamp: 1 },
        { id: 'm2', role: 'ai', content: 'Hello!', timestamp: 2 },
      ],
      studyConfig(),
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      ''
    );

    expect(result.message).toBe('Tell me about your role.');
    const body = createMock.mock.calls[0][0];
    expect(body.model).toBe(DEFAULT_OPENAI_MODEL);
    expect(body.max_output_tokens).toBe(4_096);
    expect(body.store).toBe(false);
    expect(body.text.format.type).toBe('json_schema');
    expect(body.text.format.strict).toBe(true);
    const schema = body.text.format.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual([
      'message',
      'questionAddressed',
      'phaseTransition',
      'profileUpdates',
      'shouldConclude',
    ]);
    // Nullable fields use type unions and nullable enums include null.
    expect(schema.properties.questionAddressed.type).toEqual(['integer', 'null']);
    expect(schema.properties.phaseTransition.enum).toContain(null);
    expect(schema.properties.profileUpdates.items.additionalProperties).toBe(false);
    // Interview history is flattened into the single-input format.
    expect(body.input).toContain('PARTICIPANT: Hi');
    expect(body.input).toContain('INTERVIEWER: Hello!');
  });

  it('a conversation turn reasons low, and medium when the study asks for more', async () => {
    createMock.mockResolvedValue(response(JSON.stringify(interviewJson())));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));
    const config = studyConfig();

    await provider.generateInterviewResponse(
      [],
      config,
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      ''
    );
    expect(createMock.mock.calls[0][0].reasoning).toEqual({ effort: 'low' });

    config.enableReasoning = true;
    await provider.generateInterviewResponse(
      [],
      config,
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      ''
    );
    expect(createMock.mock.calls[1][0].reasoning).toEqual({ effort: 'medium' });
  });

  it.each(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna'])('%s gets the same low effort as every model, without sampling overrides', async (model) => {
    createMock.mockResolvedValue(response(JSON.stringify(interviewJson()), model));
    const provider = new OpenAIProvider(model, 'sk-test', directEndpoint('openai'));
    await provider.generateInterviewResponse(
      [], makeStudyConfig({ aiProvider: 'openai', aiModel: model, enableReasoning: false }), null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false }, '',
    );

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
  ])('preserves quoted research content in structured responses: %s', async (message) => {
    createMock.mockResolvedValue(response(JSON.stringify({ ...interviewJson(), message })));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await provider.generateInterviewResponse(
      [], studyConfig(), null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    );

    expect(result.message).toBe(message);
  });

  it('removes outer response prose and fences without changing embedded markdown', async () => {
    const message = 'What did the ```json {"value":"}"} ``` snippet mean to you?';
    const payload = JSON.stringify({ ...interviewJson(), message });
    createMock.mockResolvedValue(response(`Here is the response:\n\`\`\`json\n${payload}\n\`\`\`\nEnd of response.`));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    const result = await provider.generateInterviewResponse(
      [], studyConfig(), null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    );

    expect(result.message).toBe(message);
  });

  it.each([
    JSON.stringify(interviewJson()).slice(0, -1),
    `${JSON.stringify(interviewJson()).slice(0, -1)}]`,
  ])('rejects truncated or mismatched structured JSON: %s', async (payload) => {
    createMock.mockResolvedValue(response(payload));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(provider.generateInterviewResponse(
      [], studyConfig(), null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      '',
    )).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('sends the study\'s own configured model and returns execution provenance with the served model', async () => {
    createMock.mockResolvedValue(response(JSON.stringify({
      statedPreferences: [],
      revealedPreferences: [],
      themes: [],
      contradictions: [],
      keyInsights: ['Insight'],
      bottomLine: 'Bottom line.',
    }), 'gpt-5.6-sol'));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));
    const studyModel = 'gpt-5.6-researcher-choice';

    const result = await provider.synthesizeInterview(
      [],
      makeStudyConfig({ aiProvider: 'openai', aiModel: studyModel }),
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null
    );

    expect(result.value.keyInsights).toEqual(['Insight']);
    expect(result.execution).toEqual({
      aiTransport: 'cloudflare-gateway',
      provider: 'openai',
      requestedModel: studyModel,
      model: 'gpt-5.6-sol',
    });
    expect(createMock.mock.calls[0][0].model).toBe(studyModel);
    expect(createMock.mock.calls[0][0].max_output_tokens).toBe(8_192);
  });

  it('fails closed instead of falling back to a default when the study has no explicit model', async () => {
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));
    const config = studyConfig();
    delete config.aiModel;

    await expect(provider.synthesizeInterview(
      [],
      config,
      { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      null
    )).rejects.toThrow('Study is missing an explicit AI model required for synthesis');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('generates a plain-text greeting without a schema', async () => {
    createMock.mockResolvedValue(response('Welcome!', 'gpt-5.6-terra'));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(provider.getInterviewGreeting(studyConfig())).resolves.toBe('Welcome!');

    const body = createMock.mock.calls[0][0];
    expect(body.text).toBeUndefined();
    expect(body.max_output_tokens).toBe(1500);
  });

  it('rejects malformed structured output as invalid-response', async () => {
    createMock.mockResolvedValue(response('{"message": 42}'));
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(provider.generateInterviewResponse(
      [],
      studyConfig(),
      null,
      { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
      ''
    )).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('classifies provider HTTP rejections as configuration errors', async () => {
    createMock.mockRejectedValue({ status: 401, name: 'AuthenticationError' });
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(provider.getInterviewGreeting(studyConfig())).rejects.toMatchObject({
      kind: 'config',
    });
  });

  it('throws ProviderFailure when the response has no text', async () => {
    createMock.mockResolvedValue({ output_text: '', model: 'gpt-5.6-terra' });
    const provider = new OpenAIProvider(DEFAULT_OPENAI_MODEL, 'sk-test', directEndpoint('openai'));

    await expect(provider.getInterviewGreeting(studyConfig())).rejects.toBeInstanceOf(ProviderFailure);
  });
});
