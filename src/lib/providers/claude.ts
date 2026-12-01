import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import Anthropic from '@anthropic-ai/sdk';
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

// Keywords Claude structured outputs refuses with 400 invalid_request_error
// (observed 24 September 2026, claude-sonnet-5: "For 'integer' type, property
// 'minimum' is not supported", and the same for 'maxItems' on arrays).
// The final validators enforce every bound removed here.
const CLAUDE_UNSUPPORTED_KEYWORDS = new Set([
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems',
]);
const claudeSchemas = new WeakMap<object, ProviderJsonSchema>();

/**
 * The provider-neutral schema in the subset Claude accepts: unsupported
 * bounds removed, and a nullable enum (`type: [T, 'null']` with `enum`, which
 * Claude refuses: "Enum value … does not match declared type") rewritten as
 * `anyOf` of the enum and `null`.
 */
export function claudeOutputSchema(schema: ProviderJsonSchema): ProviderJsonSchema {
  const cached = claudeSchemas.get(schema);
  if (cached) return cached;
  const converted = convertForClaude(schema) as ProviderJsonSchema;
  claudeSchemas.set(schema, converted);
  return converted;
}

function convertForClaude(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(convertForClaude);
  if (!node || typeof node !== 'object') return node;
  const source = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (CLAUDE_UNSUPPORTED_KEYWORDS.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, convertForClaude(child)]),
      );
    } else {
      out[key] = convertForClaude(value);
    }
  }
  const type = out.type;
  if (Array.isArray(out.enum) && Array.isArray(type) && type.includes('null')) {
    const nonNull = type.filter((entry) => entry !== 'null');
    const { type: _type, enum: values, ...rest } = out;
    return {
      ...rest,
      anyOf: [
        { type: nonNull.length === 1 ? nonNull[0] : nonNull, enum: (values as unknown[]).filter((value) => value !== null) },
        { type: 'null' },
      ],
    };
  }
  return out;
}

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

export class ClaudeProvider implements AIProvider {
  private readonly client: Anthropic;
  private readonly model: string;

  /**
   * An explicit base URL and headers, and no bearer token, so no SDK
   * environment default is ever read. Gateway headers are made exact on every
   * request (gatewayFetch).
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required for Claude provider');

    this.client = new Anthropic({
      apiKey,
      authToken: null,
      baseURL: endpoint.baseURL,
      defaultHeaders: { ...endpoint.headers },
      fetch: gatewayFetch(endpoint.headers),
    });
    this.model = model;
  }

  private async createStructured(options: {
    model: string;
    messages: Anthropic.MessageParam[];
    schema: ProviderJsonSchema;
    system?: string;
    effort: ReasoningEffort;
    maxTokens: number;
    deadlineMs: number;
    operation: string;
  }) {
    const reasoning = reasoningMembers(options.model, options.effort);
    try {
      return await withProviderDeadline(options.deadlineMs, (signal) =>
        this.client.messages.create({
          model: options.model,
          max_tokens: options.maxTokens,
          messages: options.messages,
          ...(options.system ? { system: options.system } : {}),
          ...reasoning,
          output_config: {
            ...reasoning.output_config,
            format: {
              type: 'json_schema',
              schema: claudeOutputSchema(options.schema),
            },
          },
        }, {
          signal,
          timeout: options.deadlineMs,
          // Anthropic SDK 0.125.0 per-call RequestOptions.maxRetries (client.js makeRequest).
          maxRetries: 0,
        })
      );
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('claude', options.operation, error);
    }
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    const response = await this.createStructured({
      model: this.model,
      messages: [{ role: 'user', content: request.input }],
      system: request.system,
      schema: request.schema,
      effort: request.effort,
      maxTokens: request.maxOutputTokens,
      deadlineMs: request.deadlineMs,
      operation: request.operation,
    });
    return {
      value: this.parseStructured(response, request.operation, validate),
      execution: servedExecution(response.model, null),
    };
  }

  async exploreStudy(
    input: ExplorationProviderInput,
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const resolvedDeadline = cappedDeadlineMs(deadlineMs, EXPLORATION_ATTEMPT_DEADLINE_MS);
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.createStructured({
      model: requestedModel,
      messages: [{ role: 'user', content: buildExplorationPrompt(input) }],
      system: explorationSystemPrompt,
      schema: explorationResponseSchema,
      effort: ANALYSIS_EFFORT,
      maxTokens: 12_000,
      deadlineMs: resolvedDeadline,
      operation: 'exploration',
    });
    const value = this.parseStructured(response, 'exploration', validateExplorationPayload);
    return providerResult(value, execution('claude', requestedModel, response.model));
  }

  private responseText(response: Anthropic.Message): string | undefined {
    if (response.stop_reason === 'refusal') return undefined;
    return response.content.find((block) => block.type === 'text')?.text;
  }

  private parseStructured<T>(
    response: Anthropic.Message,
    operation: string,
    validate: (input: unknown) => T,
  ): T {
    const text = this.responseText(response);
    if (!text) throw new ProviderFailure('invalid-response', `Claude ${operation} returned no text`);

    try {
      return validate(JSON.parse(cleanJSON(text)));
    } catch (error) {
      logProviderFailure('claude', `${operation}-parse`, error);
      throw new ProviderFailure(
        'invalid-response',
        `Claude ${operation} returned unparseable or malformed JSON`,
        error,
      );
    }
  }
}
