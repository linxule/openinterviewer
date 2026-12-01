import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import OpenAI from 'openai';
import {
  AIProvider,
  cleanJSON,
  type ProviderResult,
  type Served,
  type StructuredRequest,
} from '../ai';
import { gatewayFetch, type ProviderEndpoint } from './endpoint';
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

export class OpenAIProvider implements AIProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  /**
   * An explicit base URL and headers and no organization or project, so no
   * SDK environment default is ever read. Gateway headers are made exact on
   * every request (gatewayFetch).
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    if (!apiKey) throw new Error('OPENAI_API_KEY is required for OpenAI provider');

    this.client = new OpenAI({
      apiKey,
      organization: null,
      project: null,
      baseURL: endpoint.baseURL,
      defaultHeaders: { ...endpoint.headers },
      fetch: gatewayFetch(endpoint.headers),
    });
    this.model = model;
  }

  private async createResponse(options: {
    model: string;
    input: string;
    instructions?: string;
    schema?: ProviderJsonSchema;
    schemaName?: string;
    effort: ReasoningEffort;
    maxOutputTokens: number;
    deadlineMs: number;
    operation: string;
  }) {
    try {
      return await withProviderDeadline(options.deadlineMs, (signal) =>
        this.client.responses.create({
          model: options.model,
          input: options.input,
          store: false,
          max_output_tokens: options.maxOutputTokens,
          ...(options.instructions ? { instructions: options.instructions } : {}),
          ...(options.schema
            ? {
                text: {
                  format: {
                    type: 'json_schema' as const,
                    name: options.schemaName || 'openinterviewer_response',
                    schema: options.schema,
                    strict: true,
                  },
                },
              }
            : {}),
          reasoning: { effort: options.effort },
        }, {
          signal,
          timeout: options.deadlineMs,
          // OpenAI SDK 7.15.0 per-call RequestOptions.maxRetries (client.js makeRequest).
          maxRetries: 0,
        })
      );
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('openai', options.operation, error);
    }
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    const response = await this.createResponse({
      model: this.model,
      input: request.input,
      instructions: request.system,
      schema: request.schema,
      schemaName: request.schemaName,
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
    const response = await this.createResponse({
      model: requestedModel,
      input: buildExplorationPrompt(input),
      instructions: explorationSystemPrompt,
      schema: explorationResponseSchema,
      schemaName: 'study_exploration',
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 12_000,
      deadlineMs: resolvedDeadline,
      operation: 'exploration',
    });
    const value = this.parseStructured(response.output_text, 'exploration', validateExplorationPayload);
    return providerResult(value, execution('openai', requestedModel, response.model));
  }

  private parseStructured<T>(
    text: string | undefined,
    operation: string,
    validate: (input: unknown) => T,
  ): T {
    if (!text) throw new ProviderFailure('invalid-response', `OpenAI ${operation} returned no text`);

    try {
      return validate(JSON.parse(cleanJSON(text)));
    } catch (error) {
      logProviderFailure('openai', `${operation}-parse`, error);
      throw new ProviderFailure(
        'invalid-response',
        `OpenAI ${operation} returned unparseable or malformed JSON`,
        error,
      );
    }
  }
}
