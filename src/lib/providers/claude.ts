import Anthropic from '@anthropic-ai/sdk';
import { gatewayFetch, type ProviderEndpoint } from './endpoint';
import { StructuredProvider, type WireRequest } from './shared';
import type { ReasoningEffort } from './effort';
export { claudeOutputSchema } from './wireSchema';

/** The reasoning members of a Messages request: adaptive thinking, its text omitted, at `effort` (`'none'` disables thinking). */
function reasoningMembers(effort: ReasoningEffort):
  | { thinking: { type: 'disabled' }; output_config?: undefined }
  | {
      thinking: { type: 'adaptive'; display: 'omitted' };
      output_config: { effort: Exclude<ReasoningEffort, 'none' | 'minimal'> };
    } {
  if (effort === 'none') return { thinking: { type: 'disabled' } };
  const claudeEffort = effort === 'minimal' ? 'low' : effort;
  return {
    thinking: { type: 'adaptive', display: 'omitted' },
    output_config: { effort: claudeEffort },
  };
}

export class ClaudeProvider extends StructuredProvider<'claude'> {
  private readonly client: Anthropic;

  /**
   * An explicit key, base URL, headers and telemetry setting, so no SDK
   * environment default or credential file is ever read. The key travels in
   * `x-api-key` and the SDK's bearer header is removed: the gateway's Anthropic
   * path recognizes only `x-api-key` as the provider key, and without one
   * `cf-aig-no-wholesale` refuses the request. Gateway headers are made exact
   * on every request (gatewayFetch).
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    super('claude', model, 'claude');
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required for Claude provider');

    this.client = new Anthropic({
      apiKey,
      baseURL: endpoint.baseURL,
      defaultHeaders: { ...endpoint.headers, 'x-api-key': apiKey, Authorization: null },
      fetch: gatewayFetch(endpoint.headers),
      openTelemetry: { traces: false, propagation: false },
      webhookKey: null,
    });
  }

  protected async request(model: string, request: WireRequest<'claude'>, signal: AbortSignal) {
    const reasoning = reasoningMembers(request.effort);
    const response = await this.client.messages.create({
      model,
      max_tokens: request.maxOutputTokens,
      messages: [{
        role: 'user',
        content: request.images?.length
          ? [
              ...request.images.map((img) => ({
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: img.mediaType, data: img.data },
              })),
              { type: 'text' as const, text: request.input },
            ]
          : request.input,
      }],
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
