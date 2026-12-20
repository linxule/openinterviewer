import { GoogleGenAI } from '@google/genai';
import type { ProviderEndpoint } from './endpoint';
import { StructuredProvider, type WireRequest } from './shared';
import { ProviderFailure } from '../providerErrors';
export { toGeminiResponseSchema } from './wireSchema';

export class GeminiProvider extends StructuredProvider<'gemini'> {
  private readonly ai: GoogleGenAI;
  private readonly apiKey: string;

  /**
   * The Gemini API (never Vertex), a fixed API version and an explicit base
   * URL and headers, so no SDK environment default is ever read.
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    super('gemini', model, 'gemini');
    if (!apiKey) throw new Error('GEMINI_API_KEY is required');

    this.ai = new GoogleGenAI({
      apiKey,
      vertexai: false,
      apiVersion: 'v1beta',
      httpOptions: {
        baseUrl: endpoint.baseURL,
        headers: { ...endpoint.headers },
      },
    });
    this.apiKey = apiKey;
  }

  protected async request(model: string, request: WireRequest<'gemini'>, signal: AbortSignal) {
    const thinkingLevel =
      request.effort === 'none'
        ? undefined
        : request.effort === 'max'
          ? 'xhigh'
          : request.effort;
    const response = await this.ai.interactions.create({
      model,
      input: request.images?.length
        ? [
            { type: 'text', text: request.input },
            ...request.images.map((img) => ({ type: 'image' as const, mime_type: img.mediaType, data: img.data })),
          ]
        : request.input,
      store: false,
      automatic_continuation: false,
      ...(request.system ? { system_instruction: request.system } : {}),
      response_format: { type: 'text', mime_type: 'application/json', schema: request.schema },
      generation_config: {
        ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
        max_output_tokens: request.maxOutputTokens,
      },
    }, {
      timeout: request.deadlineMs,
      fetchOptions: { signal },
      // The gateway reads the provider credential from the query, not x-goog-api-key.
      query: { key: this.apiKey },
      maxRetries: 0,
    });
    if (response.status !== undefined && response.status !== 'completed') {
      throw new ProviderFailure('invalid-response', `Gemini ${request.operation} stopped incomplete (${response.status})`);
    }
    return { text: response.output_text, model: response.model };
  }
}
