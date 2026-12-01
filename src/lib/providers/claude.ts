import Anthropic from '@anthropic-ai/sdk';
import { gatewayFetch, type ProviderEndpoint } from './endpoint';
import { StructuredProvider, type WireRequest } from './shared';
import type { ReasoningEffort } from './effort';
export { claudeOutputSchema } from './wireSchema';

// Haiku 4.5 has neither adaptive thinking nor an effort setting; a study
// saved with it runs without thinking.
function takesEffort(model: string): boolean {
  return !/^claude-haiku-4-5(?:$|-)/.test(model);
}

/** The reasoning members of a Messages request: adaptive thinking, its text omitted, at `effort`. */
function reasoningMembers(model: string, effort: ReasoningEffort) {
  return takesEffort(model)
    ? { thinking: { type: 'adaptive' as const, display: 'omitted' as const }, output_config: { effort } }
    : {};
}

export class ClaudeProvider extends StructuredProvider<'claude'> {
  private readonly client: Anthropic;

  /**
   * An explicit base URL and headers, and no bearer token, so no SDK
   * environment default is ever read. Gateway headers are made exact on every
   * request (gatewayFetch).
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    super('claude', model, 'claude');
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required for Claude provider');

    this.client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: endpoint.baseURL,
      defaultHeaders: { ...endpoint.headers },
      fetch: gatewayFetch(endpoint.headers),
    });
  }

  protected async request(model: string, request: WireRequest<'claude'>, signal: AbortSignal) {
    const reasoning = reasoningMembers(model, request.effort);
    const response = await this.client.messages.create({
      model,
      max_tokens: request.maxOutputTokens,
      messages: [{ role: 'user', content: request.input }],
      ...(request.system ? { system: request.system } : {}),
      ...reasoning,
      output_config: {
        ...reasoning.output_config,
        format: { type: 'json_schema', schema: request.schema },
      },
    }, { signal, timeout: request.deadlineMs, maxRetries: 0 });
    return {
      text: response.stop_reason === 'refusal' ? undefined : response.content.find(block => block.type === 'text')?.text,
      model: response.model,
    };
  }
}
