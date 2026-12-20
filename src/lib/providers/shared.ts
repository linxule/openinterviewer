import type { AIProvider, ProviderExecution, ProviderResult, Served, StructuredRequest } from '../ai';
import type { Execution } from '../conversation/types';
import { RELEASE } from '../release';
import type { AIProviderType, StudyConfig } from '@/types';
import {
  logProviderFailure, providerCallError, ProviderFailure, ProviderTimeoutError, withProviderDeadline,
} from '../providerErrors';
import { EXPLORATION_ATTEMPT_DEADLINE_MS, type ExplorationProviderInput, type ExplorationProviderPayload } from '../exploration/types';
import { explorationSystemPrompt, buildExplorationPrompt } from '../prompts/exploration';
import { explorationResponseSchema } from '../providerSchemas';
import { validateExplorationPayload } from '../providerValidation';
import { ANALYSIS_EFFORT, type ReasoningEffort } from './effort';
import { toWireSchema, type SchemaDialect, type WireSchema } from './wireSchema';
import { validBoundedText } from '../providerRegistry';

export const INTERVIEW_DEADLINE_MS = 60_000;
export const SYNTHESIS_DEADLINE_MS = 120_000;

export function resolveSynthesisModel(studyConfig: Pick<StudyConfig, 'aiModel'>): string {
  const model = studyConfig.aiModel?.trim();
  if (!model) {
    throw new Error('Study is missing an explicit AI model required for synthesis');
  }
  return model;
}

/** A caller's deadline, never longer than the operation's own. */
export function cappedDeadlineMs(requested: number | undefined, maximum: number): number {
  if (requested === undefined) return maximum;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new Error('A provider deadline must be a positive integer');
  }
  return Math.min(requested, maximum);
}

export function providerResult<T>(
  value: T,
  execution: ProviderExecution,
): ProviderResult<T> {
  return { value, execution };
}

/**
 * The only producer of provenance, so a stored record's provider fields are
 * valid by construction: the reported model and route are bounded here
 * (`validBoundedText`, 200 characters). The requested model is the study's,
 * bounded when it was saved. Every endpoint the application builds is the
 * installation's Cloudflare AI Gateway (`providerEndpoint`).
 */
export function execution(
  provider: AIProviderType,
  requestedModel: string,
  responseModel?: string | null,
  routedProvider?: string | null,
): ProviderExecution {
  const model = typeof responseModel === 'string' ? responseModel.trim() : '';
  if (!model) {
    throw new ProviderFailure('invalid-response', `${provider} response omitted its resolved model`);
  }
  const routed = routedProvider?.trim();
  if (!validBoundedText(model) || (routed && !validBoundedText(routed))) {
    throw new ProviderFailure('invalid-response', `${provider} response named a model or route too long to record`);
  }
  return {
    provider,
    requestedModel,
    model,
    ...(routed ? { routedProvider: routed } : {}),
    aiTransport: 'cloudflare-gateway',
  };
}

/** A name a response gave, if it is one the store can record: trimmed, non-empty, at most 200 characters. */
function recordable(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : null;
  return validBoundedText(trimmed) ? trimmed : null;
}

/**
 * What made a reply: this build, and the model and route its response named.
 * A response that names neither, or a value too long to record, gives null;
 * the reply is kept whatever its metadata says.
 */
export function servedExecution(responseModel: unknown, routedProvider: unknown): Execution {
  return { release: RELEASE, model: recordable(responseModel), routedProvider: recordable(routedProvider) };
}

// Extract the JSON payload from optional provider prose or outer code fences.
// Delimiters and markdown inside JSON strings are research content, not syntax
// to strip. Leave incomplete or mismatched JSON for the caller to reject.
export const cleanJSON = (text: string): string => {
  if (!text) return '{}';
  const cleaned = text.trim();
  const start = cleaned.search(/[\[{]/);
  if (start === -1) return cleaned;

  const closingDelimiters: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i++) {
    const character = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }

    if (character === '"') inString = true;
    else if (character === '{') closingDelimiters.push('}');
    else if (character === '[') closingDelimiters.push(']');
    else if (character === '}' || character === ']') {
      if (closingDelimiters.pop() !== character) return cleaned;
      if (closingDelimiters.length === 0) return cleaned.slice(start, i + 1);
    }
  }

  return cleaned;
};

export async function runProviderCall<T>(
  provider: AIProviderType, operation: string, deadlineMs: number, fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    return await withProviderDeadline(deadlineMs, fn);
  } catch (error) {
    if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
    throw providerCallError(provider, operation, error);
  }
}

const providerNames = { claude: 'Claude', gemini: 'Gemini', openai: 'OpenAI', openrouter: 'OpenRouter' };

export function parseStructuredResponse<T>(
  provider: AIProviderType, operation: string, text: string | undefined, validate: (input: unknown) => T,
): T {
  const name = providerNames[provider];
  if (!text) throw new ProviderFailure('invalid-response', `${name} ${operation} returned no text`);
  try {
    return validate(JSON.parse(cleanJSON(text)));
  } catch (error) {
    logProviderFailure(provider, `${operation}-parse`, error);
    throw new ProviderFailure('invalid-response', `${name} ${operation} returned unparseable or malformed JSON`, error);
  }
}

export type WireRequest<D extends SchemaDialect> = Omit<StructuredRequest, 'schema'> & { schema: WireSchema<D> };
type ProviderText = { text: string | undefined; model?: string | null; routedProvider?: string | null };

export async function runExploreStudy(
  provider: AIProviderType,
  input: ExplorationProviderInput & { effort?: ReasoningEffort },
  deadlineMs: number | undefined,
  send: (model: string, request: StructuredRequest) => Promise<ProviderText>,
): Promise<ProviderResult<ExplorationProviderPayload>> {
  const deadline = cappedDeadlineMs(deadlineMs, EXPLORATION_ATTEMPT_DEADLINE_MS);
  const model = resolveSynthesisModel(input.studyConfig);
  const response = await send(model, {
    input: buildExplorationPrompt(input),
    system: explorationSystemPrompt,
    schema: explorationResponseSchema,
    schemaName: 'study_exploration',
    effort: input.effort ?? ANALYSIS_EFFORT,
    maxOutputTokens: 12_000,
    deadlineMs: deadline,
    operation: 'exploration',
  });
  const value = parseStructuredResponse(provider, 'exploration', response.text, validateExplorationPayload);
  if (provider === 'openrouter' && !response.routedProvider) {
    throw new ProviderFailure('invalid-response', 'OpenRouter response did not identify the upstream provider');
  }
  return providerResult(value, execution(provider, model, response.model, response.routedProvider));
}

/** The adapter supplies the SDK call and reads its envelope. Both operations take the same one-call path. */
export abstract class StructuredProvider<D extends SchemaDialect> implements AIProvider {
  protected constructor(
    private readonly provider: AIProviderType,
    private readonly model: string,
    private readonly dialect: D | ((model: string) => D),
  ) {}

  protected abstract request(model: string, request: WireRequest<D>, signal: AbortSignal): Promise<ProviderText>;

  private send(model: string, request: StructuredRequest): Promise<ProviderText> {
    const dialect = typeof this.dialect === 'function' ? this.dialect(model) : this.dialect;
    return runProviderCall(this.provider, request.operation, request.deadlineMs, signal =>
      this.request(model, { ...request, schema: toWireSchema(dialect, request.schema) }, signal));
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    const response = await this.send(this.model, request);
    return {
      value: parseStructuredResponse(this.provider, request.operation, response.text, validate),
      execution: servedExecution(response.model, response.routedProvider),
    };
  }

  exploreStudy(
    input: ExplorationProviderInput & { effort?: ReasoningEffort },
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    return runExploreStudy(this.provider, input, deadlineMs, (model, request) => this.send(model, request));
  }
}
