// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { ClaudeProvider, GeminiProvider, OpenAIProvider, OpenRouterProvider } from '@/lib/providers';
import { RELEASE } from '@/lib/release';
import { followupStudyResponseSchema } from '@/lib/providerSchemas';
import { validateFollowupStudy } from '@/lib/providerValidation';
import { ProviderFailure } from '@/lib/providerErrors';
import {
  type AIProviderType,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
} from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStoredInterview, makeStudyConfig } from '../fixtures/models';

const providerRequest = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    interactions = { create: providerRequest };
  },
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: providerRequest };
  },
}));
vi.mock('openai', () => ({
  default: class {
    responses = { create: providerRequest };
  },
}));
vi.mock('@openrouter/sdk', () => ({
  HTTPClient: class { addHook() { return this; } },
  OpenRouter: class {
    chat = { send: providerRequest };
  },
}));

function explorationResponse(provider: AIProviderType, model: string | null | undefined) {
  const text = JSON.stringify({
    answer: 'A synthetic exploration answer.',
    findings: [],
    limitations: ['One synthetic interview.'],
  });
  if (provider === 'claude') return { model, content: [{ type: 'text', text }] };
  if (provider === 'openrouter') return {
    model,
    choices: [{ message: { content: text } }],
    openrouterMetadata: { attempts: [{ provider: 'OpenAI', status: 200 }] },
  };
  return { model, output_text: text };
}

describe.each([
  { provider: 'gemini' as const, Provider: GeminiProvider, requestedModel: DEFAULT_GEMINI_MODEL },
  { provider: 'claude' as const, Provider: ClaudeProvider, requestedModel: DEFAULT_CLAUDE_MODEL },
  { provider: 'openai' as const, Provider: OpenAIProvider, requestedModel: DEFAULT_OPENAI_MODEL },
  { provider: 'openrouter' as const, Provider: OpenRouterProvider, requestedModel: DEFAULT_OPENROUTER_MODEL },
])('$provider served-model provenance', ({ provider, Provider, requestedModel }) => {
  const config = makeStudyConfig({ aiProvider: provider, aiModel: requestedModel });
  const interview = makeStoredInterview({ studyId: config.id, collectionConfig: config });

  it.each([undefined, null, '', ' \t '])('rejects absent or blank served models on exploreStudy (%j)', async (model) => {
    providerRequest.mockResolvedValue(explorationResponse(provider, model));
    const adapter = new Provider(requestedModel, 'synthetic-test-key', directEndpoint(provider));

    const result = adapter.exploreStudy({ question: 'What happened?', studyConfig: config, interviews: [interview] });

    await expect(result).rejects.toBeInstanceOf(ProviderFailure);
    await expect(result).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('keeps the dated served snapshot separate from the requested alias on exploreStudy and structured', async () => {
    const servedModel = `${requestedModel}-2026-09-06`;
    providerRequest.mockResolvedValue(explorationResponse(provider, ` ${servedModel} `));
    const adapter = new Provider(requestedModel, 'synthetic-test-key', directEndpoint(provider));

    const explored = await adapter.exploreStudy({ question: 'What happened?', studyConfig: config, interviews: [interview] });
    expect(explored.execution).toEqual({
      aiTransport: 'cloudflare-gateway',
      provider,
      requestedModel,
      model: servedModel,
      ...(provider === 'openrouter' ? { routedProvider: 'OpenAI' } : {}),
    });

    const followupText = JSON.stringify({
      name: 'Follow-up',
      researchQuestion: 'Why?',
      coreQuestions: ['How?'],
    });
    providerRequest.mockResolvedValue(
      provider === 'claude'
        ? { model: ` ${servedModel} `, content: [{ type: 'text', text: followupText }] }
        : provider === 'openrouter'
          ? { model: ` ${servedModel} `, choices: [{ message: { content: followupText } }], openrouterMetadata: { attempts: [{ provider: 'OpenAI', status: 200 }] } }
          : { model: ` ${servedModel} `, output_text: followupText },
    );
    const structured = await adapter.structured(
      {
        system: 'System',
        input: 'Input',
        schema: followupStudyResponseSchema,
        schemaName: 'followup_study',
        effort: 'medium',
        maxOutputTokens: 2_048,
        deadlineMs: 30_000,
        operation: 'followup',
      },
      validateFollowupStudy,
    );
    expect(structured.execution).toEqual({
      release: RELEASE,
      model: servedModel,
      routedProvider: provider === 'openrouter' ? 'OpenAI' : null,
    });
  });
});
