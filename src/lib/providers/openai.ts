import OpenAI from 'openai';
import { gatewayFetch, type ProviderEndpoint } from './endpoint';
import { StructuredProvider, type WireRequest } from './shared';

export class OpenAIProvider extends StructuredProvider<'strict'> {
  private readonly client: OpenAI;

  /**
   * An explicit base URL and headers and no organization or project, so no
   * SDK environment default is ever read. Gateway headers are made exact on
   * every request (gatewayFetch).
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    super('openai', model, 'strict');
    if (!apiKey) throw new Error('OPENAI_API_KEY is required for OpenAI provider');

    this.client = new OpenAI({
      apiKey,
      organization: null,
      project: null,
      baseURL: endpoint.baseURL,
      defaultHeaders: { ...endpoint.headers },
      fetch: gatewayFetch(endpoint.headers),
    });
  }

  protected async request(model: string, request: WireRequest<'strict'>, signal: AbortSignal) {
    const response = await this.client.responses.create({
      model,
      input: request.images?.length
        ? [{
            role: 'user' as const,
            content: [
              { type: 'input_text' as const, text: request.input },
              ...request.images.map((img) => ({
                type: 'input_image' as const,
                image_url: `data:${img.mediaType};base64,${img.data}`,
                detail: 'auto' as const,
              })),
            ],
          }]
        : request.input,
      store: false,
      max_output_tokens: request.maxOutputTokens,
      ...(request.system ? { instructions: request.system } : {}),
      text: {
        format: {
          type: 'json_schema', name: request.schemaName || 'openinterviewer_response', schema: request.schema, strict: true,
        },
      },
      reasoning: { effort: request.effort },
    }, { signal, timeout: request.deadlineMs, maxRetries: 0 });
    return { text: response.output_text, model: response.model };
  }
}
