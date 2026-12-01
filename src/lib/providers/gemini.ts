import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import { GoogleGenAI } from '@google/genai';
import {
  AIProvider,
  cleanJSON,
  type ProviderResult,
  type Served,
  type StructuredRequest,
} from '../ai';
import type { ProviderEndpoint } from './endpoint';
import {
  buildExplorationPrompt,
  explorationSystemPrompt,
} from '../prompts';
import {
  ProviderFailure,
  ProviderTimeoutError,
  logProviderFailure,
  providerCallError,
  withProviderDeadline,
} from '../providerErrors';
import { validateExplorationPayload } from '../providerValidation';
import { explorationResponseSchema, type ProviderJsonSchema } from '../providerSchemas';
import {
  execution,
  cappedDeadlineMs,
  providerResult,
  resolveSynthesisModel,
  servedExecution,
} from './shared';
import { ANALYSIS_EFFORT, type ReasoningEffort } from './effort';
import { EXPLORATION_ATTEMPT_DEADLINE_MS } from '../exploration/types';

// Gemini's Interactions API response_format.schema rejects these JSON Schema
// keywords (maxItems confirmed by live bisect 2026-09-05 on gemini-3.8-flash)
// keywords with a 400 (`Request contains an invalid argument`), even though
// they are valid JSON Schema and accepted by every other provider adapter.
// All bounds are re-enforced server-side by src/lib/providerValidation.ts,
// so stripping them from the WIRE schema Gemini sees loses no safety — only
// this adapter's outbound request is affected; the shared schemas in
// src/lib/providerSchemas.ts stay strict for every other provider.
// Strip maximum alongside minimum for exploration's positional bounds rather
// than depending on a provider-specific range-keyword subset.
const GEMINI_UNSUPPORTED_SCHEMA_KEYWORDS = ['maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'] as const;

export function toGeminiResponseSchema(schema: ProviderJsonSchema): ProviderJsonSchema {
  function strip(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(strip);
    }
    if (value !== null && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if ((GEMINI_UNSUPPORTED_SCHEMA_KEYWORDS as readonly string[]).includes(key)) continue;
        result[key] = strip(entry);
      }
      return result;
    }
    return value;
  }
  return strip(schema) as ProviderJsonSchema;
}

export class GeminiProvider implements AIProvider {
  private readonly ai: GoogleGenAI;
  private readonly apiKey: string;
  private readonly model: string;

  /**
   * The Gemini API (never Vertex), a fixed API version and an explicit base
   * URL and headers, so no SDK environment default is ever read.
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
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
    this.model = model;
    this.apiKey = apiKey;
  }

  private async createInteraction(options: {
    model: string;
    input: string;
    systemInstruction?: string;
    schema?: ProviderJsonSchema;
    effort: ReasoningEffort;
    maxOutputTokens?: number;
    deadlineMs: number;
    operation: string;
  }) {
    try {
      const response = await withProviderDeadline(options.deadlineMs, (signal) =>
        this.ai.interactions.create({
          model: options.model,
          input: options.input,
          store: false,
          automatic_continuation: false,
          ...(options.systemInstruction
            ? { system_instruction: options.systemInstruction }
            : {}),
          ...(options.schema
            ? {
                response_format: {
                  type: 'text' as const,
                  mime_type: 'application/json' as const,
                  schema: toGeminiResponseSchema(options.schema),
                },
              }
            : {}),
          generation_config: {
            thinking_level: options.effort,
            ...(options.maxOutputTokens !== undefined ? { max_output_tokens: options.maxOutputTokens } : {}),
          },
        }, {
          timeout: options.deadlineMs,
          fetchOptions: { signal },
          // A gateway that requires provider credentials does not count the
          // `x-goog-api-key` header as one and refuses the request; it reads `?key=`.
          query: { key: this.apiKey },
          // @google/genai 2.22.0 Interactions per-call maxRetries: the bridge maps
          // it to retries.maxRetries, and 0 permits a single attempt.
          maxRetries: 0,
        })
      );
      if (response.status !== undefined && response.status !== 'completed') {
        throw new ProviderFailure(
          'invalid-response',
          `Gemini ${options.operation} stopped incomplete (${response.status})`,
        );
      }
      return response;
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('gemini', options.operation, error);
    }
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    const response = await this.createInteraction({
      model: this.model,
      input: request.input,
      systemInstruction: request.system,
      schema: request.schema,
      effort: request.effort,
      maxOutputTokens: request.maxOutputTokens,
      deadlineMs: request.deadlineMs,
      operation: request.operation,
    });
    return {
      value: this.parseStructured(response.output_text, request.operation, validate),
      execution: servedExecution(response.model, null),
    };
  }

  async exploreStudy(
    input: ExplorationProviderInput,
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const resolvedDeadline = cappedDeadlineMs(deadlineMs, EXPLORATION_ATTEMPT_DEADLINE_MS);
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.createInteraction({
      model: requestedModel,
      input: buildExplorationPrompt(input),
      systemInstruction: explorationSystemPrompt,
      schema: explorationResponseSchema,
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 12_000,
      deadlineMs: resolvedDeadline,
      operation: 'exploration',
    });
    const value = this.parseStructured(response.output_text, 'exploration', validateExplorationPayload);
    return providerResult(value, execution('gemini', requestedModel, response.model));
  }

  private parseStructured<T>(
    text: string | undefined,
    operation: string,
    validate: (input: unknown) => T,
  ): T {
    if (!text) {
      throw new ProviderFailure('invalid-response', `Gemini ${operation} returned no text`);
    }
    try {
      return validate(JSON.parse(cleanJSON(text)));
    } catch (error) {
      logProviderFailure('gemini', `${operation}-parse`, error);
      throw new ProviderFailure(
        'invalid-response',
        `Gemini ${operation} returned unparseable or malformed JSON`,
        error,
      );
    }
  }
}
