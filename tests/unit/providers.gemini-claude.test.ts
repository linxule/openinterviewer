// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from '@/lib/providers/gemini';
import { ClaudeProvider } from '@/lib/providers/claude';
import { RELEASE } from '@/lib/release';
import { followupStudyResponseSchema, interviewerReplySchema } from '@/lib/providerSchemas';
import { validateFollowupStudy, validateInterviewerReply } from '@/lib/providerValidation';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
} from '@/types';
import { providerEndpoint } from '@/lib/providers/endpoint';

const gateway = { accountId: '0123456789abcdef0123456789abcdef', gatewayId: 'interview-test', token: 'synthetic-gateway-run-token' };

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

const reply = {
  next: 'continue',
  text: 'Could you tell me more?',
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

const followup = {
  name: 'Follow-up study',
  researchQuestion: 'Why?',
  coreQuestions: ['How?'],
};

beforeEach(() => {
  geminiCreateMock.mockReset();
  geminiCtorMock.mockReset();
  claudeCreateMock.mockReset();
  claudeCtorMock.mockReset();
});

describe('GeminiProvider Interactions API', () => {
  it('uses stateless Interactions structured output with sanitized schema and thinking_level', async () => {
    geminiCreateMock.mockResolvedValue({
      output_text: JSON.stringify(reply),
      model: DEFAULT_GEMINI_MODEL,
    });
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', providerEndpoint('gemini', gateway));

    await provider.structured({
      system: 'System instructions.',
      input: 'turn-0\nturn-11',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort: 'low',
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply);

    const request = geminiCreateMock.mock.calls[0][0];
    expect(request).toMatchObject({
      model: DEFAULT_GEMINI_MODEL,
      store: false,
      automatic_continuation: false,
      system_instruction: 'System instructions.',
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

  it.each(['requires_continuation', 'incomplete'])('refuses %s after one request, even with usable output', async (status) => {
    geminiCreateMock.mockResolvedValue({
      status,
      continuation_token: 'tok_partial',
      output_text: JSON.stringify(reply),
      model: DEFAULT_GEMINI_MODEL,
    });
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', providerEndpoint('gemini', gateway));

    await expect(provider.structured({
      system: 'System instructions.',
      input: 'Participant transcript',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort: 'low',
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply)).rejects.toMatchObject({ kind: 'invalid-response' });

    expect(geminiCreateMock).toHaveBeenCalledTimes(1);
    expect(geminiCreateMock.mock.calls[0][0].automatic_continuation).toBe(false);
  });

  it('sends the adapter\'s configured model, strips Gemini-rejected schema bounds, and records the served model', async () => {
    geminiCreateMock.mockResolvedValue({
      output_text: JSON.stringify(followup),
      model: 'gemini-4-argon-2026-07-15',
    });
    const studyModel = 'gemini-3.8-flash-researcher-choice';
    const provider = new GeminiProvider(studyModel, 'gemini-test', providerEndpoint('gemini', gateway));

    const result = await provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 45_000,
      operation: 'followup',
    }, validateFollowupStudy);

    expect(geminiCreateMock.mock.calls[0][0].model).toBe(studyModel);
    expect(result.execution).toEqual({
      release: RELEASE,
      model: 'gemini-4-argon-2026-07-15',
      routedProvider: null,
    });
    expect(geminiCreateMock.mock.calls[0][0].store).toBe(false);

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
    expect(seenKeys.has('maxItems')).toBe(false);
    expect(seenKeys.has('minItems')).toBe(false);
  });

  it.each([
    ['none' as const, undefined],
    ['minimal' as const, 'minimal'],
    ['low' as const, 'low'],
    ['medium' as const, 'medium'],
    ['high' as const, 'high'],
    ['xhigh' as const, 'xhigh'],
    ['max' as const, 'xhigh'],
  ])('maps effort %s to Gemini thinking_level %s', async (effort, expectedLevel) => {
    geminiCreateMock.mockResolvedValue({
      output_text: JSON.stringify(reply),
      model: DEFAULT_GEMINI_MODEL,
    });
    const provider = new GeminiProvider(DEFAULT_GEMINI_MODEL, 'gemini-test', providerEndpoint('gemini', gateway));

    await provider.structured({
      system: 'System instructions.',
      input: 'Hello',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort,
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply);

    const genConfig = geminiCreateMock.mock.calls[0][0].generation_config;
    expect(genConfig.thinking_level).toBe(expectedLevel);
    expect(genConfig.max_output_tokens).toBe(4_096);
  });
});

describe('ClaudeProvider native structured output', () => {
  it.each([
    ['claude-sonnet-5-5', 'none' as const, { type: 'disabled' }, undefined],
    ['claude-sonnet-5-5', 'minimal' as const, { type: 'adaptive', display: 'omitted' }, 'low'],
    ['claude-sonnet-5-5', 'low' as const, { type: 'adaptive', display: 'omitted' }, 'low'],
    ['claude-sonnet-5-5', 'medium' as const, { type: 'adaptive', display: 'omitted' }, 'medium'],
    ['claude-opus-5-5', 'high' as const, { type: 'adaptive', display: 'omitted' }, 'high'],
    ['claude-opus-5-5', 'xhigh' as const, { type: 'adaptive', display: 'omitted' }, 'xhigh'],
    ['claude-opus-5-5', 'max' as const, { type: 'adaptive', display: 'omitted' }, 'max'],
    ['claude-haiku-5-5', 'low' as const, { type: 'adaptive', display: 'omitted' }, 'low'],
    ['claude-fable-5', 'medium' as const, { type: 'adaptive', display: 'omitted' }, 'medium'],
    ['claude-haiku-4-5', 'medium' as const, { type: 'adaptive', display: 'omitted' }, 'medium'],
    ['claude-haiku-4-5', 'none' as const, { type: 'disabled' }, undefined],
  ])('%s at effort %s sends thinking %j and effort %s, without forced tools or sampling', async (model, effort, thinking, expectedEffort) => {
    claudeCreateMock.mockResolvedValue({
      content: [
        { type: 'redacted_thinking', data: 'opaque synthetic block' },
        { type: 'text', text: JSON.stringify(reply) },
      ],
      model,
    });
    const provider = new ClaudeProvider(model, 'claude-test', providerEndpoint('claude', gateway));
    const result = await provider.structured({
      system: 'System',
      input: 'Hello',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort,
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply);

    expect(result.value).toMatchObject({ ends: false, text: 'Could you tell me more?' });
    expect(claudeCreateMock).toHaveBeenCalledTimes(1);
    const request = claudeCreateMock.mock.calls[0][0];
    expect(request.thinking).toEqual(thinking);
    expect(request.output_config.effort).toBe(expectedEffort);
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
        ...(hasText ? [{ type: 'text', text: JSON.stringify(followup) }] : []),
      ],
      model: 'claude-sonnet-5-5',
      stop_reason: 'refusal',
    });
    const provider = new ClaudeProvider('claude-sonnet-5-5', 'claude-test', providerEndpoint('claude', gateway));

    await expect(provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 5_000,
      operation: 'followup',
    }, validateFollowupStudy)).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(claudeCreateMock).toHaveBeenCalledTimes(1);
    expect(claudeCreateMock.mock.calls[0][1].maxRetries).toBe(0);
  });

  it('sends the adapter\'s configured model and records the served model snapshot', async () => {
    claudeCreateMock.mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(followup) }],
      model: 'claude-opus-5-20260801',
    });
    const studyModel = 'claude-opus-5-researcher-choice';
    const provider = new ClaudeProvider(studyModel, 'claude-test', providerEndpoint('claude', gateway));

    const result = await provider.structured({
      system: 'System',
      input: 'Input',
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: 'medium',
      maxOutputTokens: 2_048,
      deadlineMs: 45_000,
      operation: 'followup',
    }, validateFollowupStudy);

    expect(claudeCreateMock.mock.calls[0][0].model).toBe(studyModel);
    expect(result.execution).toEqual({
      release: RELEASE,
      model: 'claude-opus-5-20260801',
      routedProvider: null,
    });
  });
});
