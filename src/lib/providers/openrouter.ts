import { HTTPClient, OpenRouter } from '@openrouter/sdk';
import { withExactGatewayHeaders, type ProviderEndpoint } from './endpoint';
import { StructuredProvider, type WireRequest } from './shared';
import type { ReasoningEffort } from './effort';
import { ProviderFailure } from '../providerErrors';
import { isListedModel } from '../providerRegistry';
import { openRouterDialect, type SchemaDialect } from './wireSchema';

const ROUTING_POLICY = {
  requireParameters: true,
  dataCollection: 'deny' as const,
  zdr: true,
  allowFallbacks: false,
};

// With requireParameters, OpenRouter refuses (404) a model with no endpoint
// that takes every parameter sent, and many models take no reasoning setting.
// Every model the picker offers takes low and medium; any other slug gets no
// `reasoning` member and runs at its own default.
function reasoningMember(model: string, effort: ReasoningEffort): { reasoning?: { effort: ReasoningEffort } } {
  return isListedModel('openrouter', model) ? { reasoning: { effort } } : {};
}

type OpenRouterChatResponse = Awaited<ReturnType<OpenRouter['chat']['send']>> & {
  choices: Array<{ message: { content?: unknown; model?: string } }>;
  model: string;
  openrouterMetadata?: {
    attempts?: Array<{ provider: string; status: number }>;
    endpoints?: { available?: Array<{ provider?: string; selected?: boolean }> };
  };
};

/**
 * The upstream provider that served the response. The last successful entry
 * of `attempts` when OpenRouter reports attempts (and nothing if none
 * succeeded); otherwise the one endpoint marked `selected`. OpenRouter omits `attempts` on a single-endpoint route
 * (observed 24 September 2026: `attempt: 1`, `strategy: "direct"`, no
 * `attempts`, `endpoints.available[{ provider: "Azure", selected: true }]`;
 * @openrouter/sdk 1.2.117 types `attempts` as optional). None, or more than
 * one selected endpoint, identifies nothing.
 */
export function upstreamProvider(metadata: OpenRouterChatResponse['openrouterMetadata']): string | null {
  if (metadata?.attempts?.length) {
    const attempt = metadata.attempts.findLast((entry) => entry.status >= 200 && entry.status < 300);
    return attempt?.provider?.trim() || null;
  }
  const selected = metadata?.endpoints?.available?.filter((endpoint) => endpoint.selected === true) ?? [];
  if (selected.length !== 1) return null;
  return selected[0].provider?.trim() || null;
}

export class OpenRouterProvider extends StructuredProvider<SchemaDialect> {
  private readonly client: OpenRouter;

  /**
   * An explicit server URL, so the SDK never reads OPENROUTER_BASE_URL. The
   * SDK has no default headers, so gateway headers are set, exactly, by a
   * beforeRequest hook on its HTTP client.
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    super('openrouter', model, openRouterDialect);
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is required for OpenRouter provider');

    const gatewayHeaders = endpoint.headers;
    const httpClient = new HTTPClient().addHook('beforeRequest', (request) => {
      withExactGatewayHeaders(request.headers, gatewayHeaders);
    });
    this.client = new OpenRouter({
      apiKey,
      appTitle: 'OpenInterviewer',
      serverURL: endpoint.baseURL,
      httpClient,
    });
  }

  protected async request(model: string, request: WireRequest<SchemaDialect>, signal: AbortSignal) {
    const response = await this.client.chat.send({
      xOpenRouterMetadata: 'enabled',
      chatRequest: {
        model,
        messages: [
          ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
          {
            role: 'user',
            content: request.images?.length
              ? [
                  { type: 'text' as const, text: request.input },
                  ...request.images.map((img) => ({
                    type: 'image_url' as const,
                    imageUrl: { url: `data:${img.mediaType};base64,${img.data}` },
                  })),
                ]
              : request.input,
          },
        ],
        stream: false,
        maxCompletionTokens: request.maxOutputTokens,
        provider: ROUTING_POLICY,
        ...reasoningMember(model, request.effort),
        responseFormat: {
          type: 'json_schema',
          jsonSchema: { name: request.schemaName || 'openinterviewer_response', schema: request.schema, strict: true },
        },
      },
    }, { signal, timeoutMs: request.deadlineMs, retries: { strategy: 'none' } });
    if (!('choices' in response)) throw new ProviderFailure('invalid-response', 'OpenRouter returned a stream unexpectedly');
    const reply = response as OpenRouterChatResponse;
    const message = reply.choices[0]?.message;
    return {
      text: typeof message?.content === 'string' ? message.content : undefined,
      model: message?.model || reply.model,
      routedProvider: upstreamProvider(reply.openrouterMetadata),
    };
  }
}
