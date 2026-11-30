// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from '@/lib/providers/gemini';
import { ClaudeProvider, getClaudeThinkingConfig } from '@/lib/providers/claude';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
} from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStudyConfig } from '../fixtures/models';

const geminiCreateMock = vi.hoisted(() => vi.fn());
const geminiCtorMock = vi.hoisted(() => vi.fn());
const claudeCreateMock = vi.hoisted(() => vi.fn());
const claudeCtorMock = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    interactions = { create: geminiCreateMock };
    constructor(...args: unknown[]) {
      geminiCtorMock(...args);
    }
  },
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class MockAnthropic {
    messages = { create: claudeCreateMock };
    constructor(...args: unknown[]) {
      claudeCtorMock(...args);
    }
  },
}));

const interview = {
  message: 'Could you tell me more?',
  questionAddressed: null,
  phaseTransition: null,
  profileUpdates: [],
  shouldConclude: false,
};

const synthesis = {
  statedPreferences: [],
  revealedPreferences: [],
  themes: [],
  contradictions: [],
  keyInsights: ['Insight'],
  bottomLine: 'Bottom line.',
};

const progress = {
  questionsAsked: [],
  total: 1,
  currentPhase: 'background' as const,
  isComplete: false,
};

const behavior = {
  timePerTopic: {},
  messagesPerTopic: {},
  topicsExplored: [],
  contradictions: [],
};

beforeEach(() => {
  geminiCreateMock.mockReset();
  geminiCtorMock.mockReset();
  claudeCreateMock.mockReset();
  claudeCtorMock.mockReset();
});

describe('GeminiProvider Interactions API', () => {
  it('uses stateless Interactions structured output with full bounded history', async () => {
    geminiCreateMock.mockResolvedValue({
      output_text: JSON.stringify(interview),
      model: DEFAULT_GEMINI_MODEL,
    });
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', directEndpoint('gemini'));
    const config = makeStudyConfig({
      aiProvider: 'gemini',
      aiModel: DEFAULT_GEMINI_MODEL,
      enableReasoning: false,
    });
    const history = Array.from({ length: 12 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 === 0 ? 'user' as const : 'ai' as const,
      content: `turn-${index}`,
      timestamp: index,
    }));

    await provider.generateInterviewResponse(history, config, null, progress, '');

    const request = geminiCreateMock.mock.calls[0][0];
    expect(request).toMatchObject({
      model: DEFAULT_GEMINI_MODEL,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
      },
      generation_config: { thinking_level: 'low' },
    });
    expect(request.response_format.schema.additionalProperties).toBe(false);
    expect(request.input).toContain('turn-0');
    expect(request.input).toContain('turn-11');
    expect(request.previous_interaction_id).toBeUndefined();
  });

  it('sends the study\'s own configured model and returns requested/resolved provenance', async () => {
    geminiCreateMock.mockResolvedValue({
      output_text: JSON.stringify(synthesis),
      model: 'gemini-4-argon-2026-07-15',
    });
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', directEndpoint('gemini'));
    const studyModel = 'gemini-3.8-flash-researcher-choice';

    const result = await provider.synthesizeInterview(
      [],
      makeStudyConfig({ aiProvider: 'gemini', aiModel: studyModel }),
      behavior,
      null,
    );

    expect(geminiCreateMock.mock.calls[0][0].model).toBe(studyModel);
    expect(result.execution).toEqual({
      provider: 'gemini',
      requestedModel: studyModel,
      model: 'gemini-4-argon-2026-07-15',
    });
    expect(geminiCreateMock.mock.calls[0][0].store).toBe(false);

    // Gemini's Interactions API rejects response_format schemas containing
    // maxLength/minimum/minItems with a 400, even though synthesisResponseSchema
    // (shared with every other provider) legitimately declares them. See
    // toGeminiResponseSchema in src/lib/providers/gemini.ts.
    const sentSchema = geminiCreateMock.mock.calls[0][0].response_format.schema;
    const seenKeys = new Set<string>();
    (function collect(value: unknown) {
      if (Array.isArray(value)) {
        value.forEach(collect);
        return;
      }
      if (value !== null && typeof value === 'object') {
        for (const [key, entry] of Object.entries(value)) {
          seenKeys.add(key);
          collect(entry);
        }
      }
    })(sentSchema);
    expect(seenKeys.has('maxLength')).toBe(false);
    expect(seenKeys.has('minimum')).toBe(false);
    expect(seenKeys.has('minItems')).toBe(false);
  });

  it('fails closed instead of falling back to a default when the study has no explicit model', async () => {
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', directEndpoint('gemini'));
    const config = makeStudyConfig({ aiProvider: 'gemini', aiModel: DEFAULT_GEMINI_MODEL });
    delete config.aiModel;

    await expect(provider.synthesizeInterview([], config, behavior, null)).rejects.toThrow(
      'Study is missing an explicit AI model required for synthesis',
    );
    expect(geminiCreateMock).not.toHaveBeenCalled();
  });
});

describe('getClaudeThinkingConfig', () => {
  it.each([
    'claude-opus-5-5',
    'claude-fable-5',
    'claude-fable-5-2',
    'claude-mythos-5-1',
  ])('%s keeps adaptive thinking when reasoning is off, because it cannot be turned off', (model) => {
    expect(getClaudeThinkingConfig(model, false)).toEqual({ type: 'adaptive', display: 'omitted' });
  });

  it('Haiku 5.5 thinks adaptively when reasoning is on or unset, and accepts off', () => {
    expect(getClaudeThinkingConfig('claude-haiku-5-5', true)).toEqual({ type: 'adaptive', display: 'omitted' });
    expect(getClaudeThinkingConfig('claude-haiku-5-5')).toEqual({ type: 'adaptive', display: 'omitted' });
    expect(getClaudeThinkingConfig('claude-haiku-5-5', false)).toEqual({ type: 'disabled' });
    expect(getClaudeThinkingConfig('claude-haiku-4-5', true)).toBeUndefined();
  });

  it('still turns thinking off on a dated Opus 5 snapshot', () => {
    expect(getClaudeThinkingConfig('claude-opus-5-20260801', false)).toEqual({ type: 'disabled' });
  });
});

describe('ClaudeProvider native structured output', () => {
  it.each([
    ['claude-sonnet-5-5', { type: 'between_tools' }],
    ['claude-sonnet-5', { type: 'disabled' }],
    ['claude-haiku-4-5', { type: 'disabled' }],
    // Thinking cannot be turned off on these models.
    ['claude-fable-5', { type: 'adaptive', display: 'omitted' }],
  ])('%s uses compatible reasoning-off semantics without forced tools or sampling', async (model, thinking) => {
    claudeCreateMock.mockResolvedValue({
      content: [
        { type: 'redacted_thinking', data: 'opaque synthetic block' },
        { type: 'text', text: JSON.stringify(interview) },
      ],
      model,
    });
    const provider = new ClaudeProvider(model, 'claude-test', directEndpoint('claude'));
    const result = await provider.generateInterviewResponse(
      [{ id: 'm1', role: 'user', content: 'Hello', timestamp: 1 }],
      makeStudyConfig({ aiProvider: 'claude', aiModel: model, enableReasoning: false }),
      null, progress, '',
    );

    expect(result).toEqual(interview);
    expect(claudeCreateMock).toHaveBeenCalledTimes(1);
    const request = claudeCreateMock.mock.calls[0][0];
    expect(request.thinking).toEqual(thinking);
    expect(request.output_config.format.type).toBe('json_schema');
    expect(request.output_config.format.schema.additionalProperties).toBe(false);
    expect(request.messages).toEqual([{ role: 'user', content: 'Hello' }]);
    for (const name of ['tools', 'tool_choice', 'temperature', 'top_p', 'top_k']) {
      expect(request).not.toHaveProperty(name);
    }
  });

  it.each([false, true])('fails closed on a Sonnet 5.5 refusal even with schema-valid text (%s)', async (hasText) => {
    claudeCreateMock.mockResolvedValue({
      content: [
        { type: 'redacted_thinking', data: 'opaque synthetic block' },
        ...(hasText ? [{ type: 'text', text: JSON.stringify(synthesis) }] : []),
      ],
      model: 'claude-sonnet-5-5',
      stop_reason: 'refusal',
    });
    const provider = new ClaudeProvider('claude-sonnet-5-5', 'claude-test', directEndpoint('claude'));

    await expect(provider.synthesizeInterview(
      [], makeStudyConfig({ aiProvider: 'claude', aiModel: 'claude-sonnet-5-5' }), behavior, null,
      { kind: 'queued-synthesis', deadlineMs: 5_000 },
    )).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(claudeCreateMock).toHaveBeenCalledTimes(1);
    expect(claudeCreateMock.mock.calls[0][1].maxRetries).toBe(0);
  });

  it('uses output_config.format and adaptive thinking without pseudo-tools', async () => {
    claudeCreateMock.mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(interview) }],
      model: DEFAULT_CLAUDE_MODEL,
    });
    const provider = new ClaudeProvider(DEFAULT_CLAUDE_MODEL, 'claude-test', directEndpoint('claude'));
    const config = makeStudyConfig({
      aiProvider: 'claude',
      aiModel: DEFAULT_CLAUDE_MODEL,
      enableReasoning: true,
    });

    await provider.generateInterviewResponse(
      [{ id: 'm1', role: 'user', content: 'Hello', timestamp: 1 }],
      config,
      null,
      progress,
      '',
    );

    const request = claudeCreateMock.mock.calls[0][0];
    expect(request.model).toBe(DEFAULT_CLAUDE_MODEL);
    expect(request.output_config.format).toMatchObject({ type: 'json_schema' });
    expect(request.output_config.format.schema.additionalProperties).toBe(false);
    expect(request.thinking).toEqual({ type: 'adaptive', display: 'omitted' });
    expect(request.tools).toBeUndefined();
    expect(request.tool_choice).toBeUndefined();
  });

  it('sends the study\'s own configured model and returns requested/resolved provenance', async () => {
    claudeCreateMock.mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(synthesis) }],
      model: 'claude-opus-5-20260801',
    });
    const provider = new ClaudeProvider(DEFAULT_CLAUDE_MODEL, 'claude-test', directEndpoint('claude'));
    const studyModel = 'claude-opus-5-researcher-choice';

    const result = await provider.synthesizeInterview(
      [],
      makeStudyConfig({ aiProvider: 'claude', aiModel: studyModel }),
      behavior,
      null,
    );

    expect(claudeCreateMock.mock.calls[0][0].model).toBe(studyModel);
    expect(result.execution).toEqual({
      provider: 'claude',
      requestedModel: studyModel,
      model: 'claude-opus-5-20260801',
    });
  });

  it('fails closed instead of falling back to a default when the study has no explicit model', async () => {
    const provider = new ClaudeProvider(DEFAULT_CLAUDE_MODEL, 'claude-test', directEndpoint('claude'));
    const config = makeStudyConfig({ aiProvider: 'claude', aiModel: DEFAULT_CLAUDE_MODEL });
    delete config.aiModel;

    await expect(provider.synthesizeInterview([], config, behavior, null)).rejects.toThrow(
      'Study is missing an explicit AI model required for synthesis',
    );
    expect(claudeCreateMock).not.toHaveBeenCalled();
  });
});
