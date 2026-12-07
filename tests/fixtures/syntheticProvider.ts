// A synthetic provider: success bodies in each provider's own wire shape, for
// tests and walks that answer the real adapters' requests with no network.

import type { AIProviderType } from '@/types';

/** The six cf-aig-* headers every gateway request carries and no other, written out so a seventh fails. */
export const CF_AIG_HEADERS = [
  'cf-aig-authorization',
  'cf-aig-collect-log',
  'cf-aig-collect-log-payload',
  'cf-aig-max-attempts',
  'cf-aig-no-wholesale',
  'cf-aig-skip-cache',
];

export interface SyntheticServed {
  /** The model the response names; null leaves it out. */
  model: string | null;
  /** OpenRouter only: the upstream provider its metadata names; null leaves the metadata out. */
  upstream?: string | null;
}

/** The provider an AI Gateway request is for, from its native path segment. */
export function gatewayProviderOf(url: string): AIProviderType {
  const slug = new URL(url).pathname.split('/')[4];
  const provider = ({ anthropic: 'claude', openai: 'openai', 'google-ai-studio': 'gemini', openrouter: 'openrouter' } as const)[
    slug as 'anthropic' | 'openai' | 'google-ai-studio' | 'openrouter'
  ];
  if (!provider) throw new Error(`not an AI Gateway provider path: ${url}`);
  return provider;
}

/** `text` as the model's output, in `provider`'s success body. */
export function syntheticBody(provider: AIProviderType, text: string, served: SyntheticServed): unknown {
  const model = served.model === null ? {} : { model: served.model };
  switch (provider) {
    case 'openai':
      return {
        id: 'resp_synthetic', object: 'response', created_at: 1, status: 'completed', ...model,
        output: [{ type: 'message', id: 'msg_synthetic', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      };
    case 'claude':
      return {
        id: 'msg_synthetic', type: 'message', role: 'assistant', ...model,
        content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    case 'gemini':
      return {
        id: 'interaction_synthetic', ...model, status: 'completed', role: 'model',
        created: '2026-09-24T00:00:00Z', updated: '2026-09-24T00:00:00Z',
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      };
    case 'openrouter':
      return {
        id: 'gen_synthetic', object: 'chat.completion', created: 1, ...model, system_fingerprint: null,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
        ...(served.upstream === null ? {} : {
          openrouter_metadata: {
            attempt: 1,
            attempts: [{ model: served.model ?? 'unnamed', provider: served.upstream ?? 'OpenAI', status: 200 }],
            endpoints: { available: [], total: 0 },
            is_byok: false,
            region: null,
            requested: served.model ?? 'unnamed',
            strategy: 'direct',
            summary: 'synthetic',
          },
        }),
      };
  }
}

/** A valid interviewer reply, as a model returns it. */
/** An interviewer reply as a model writes it: its decision first, then its words (a message the participant answers, or the farewell when it ends). */
export function interviewerReplyText(text: string, fields: { ends?: boolean; asks?: string | null; covered?: string[] } = {}): string {
  return JSON.stringify({ next: fields.ends ? 'end' : 'continue', text, asks: fields.asks ?? null, covered: fields.covered ?? [], revisit: [], profile: [] });
}
