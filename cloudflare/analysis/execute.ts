// Queued reading and cross-case execution. Constructs the frozen run's native
// adapter with an explicit key, model and endpoint, runs exactly one
// structured request within the queued deadline, and classifies the outcome.
// Never consults study defaults, deployment model overrides or env fallbacks.
//
// Adapters load on first use. Each is reached only through a literal dynamic
// import, so the Worker bundle keeps it and its SDK in lazily initialized
// modules: an isolate evaluates one SDK when a queued run for that provider
// executes, never at startup.

import type { AIProvider, Served, StructuredRequest } from '../../src/lib/ai';
import { ProviderFailure, ProviderTimeoutError } from '../../src/lib/providerErrors';
import { PROVIDER_KEY_NAMES } from '../../src/lib/providerRegistry';
import type { RequestLogReason } from '../../src/lib/requestLog';
import type { RunInput, RunOutcome } from '../../src/lib/storage/methods';
import type { AIProviderType } from '../../src/types';
import { utf8Bytes } from '../../src/lib/byteSize';
import { ANALYSIS_EFFORT } from '../../src/lib/providers/effort';
import type { ProviderEndpoint } from '../../src/lib/providers/endpoint';
import { buildCrossCasePrompt, buildReadingPrompt } from '../../src/lib/prompts/reading';
import { crossCaseFromReply } from '../../src/lib/reading/crossCase';
import { readingFromReply } from '../../src/lib/reading/passages';
import { crossCaseResponseSchema, readingResponseSchema } from '../../src/lib/reading/schemas';
import { MAX_STORED_AGGREGATE_BYTES } from '../workspace/reads';
import { MAX_ROW_BYTES } from '../workspace/studies';

export type StructuredRunner = Pick<AIProvider, 'structured'>;
export type ClassifiedRunOutcome = { outcome: RunOutcome; reason?: RequestLogReason };

const READING_MAX_OUTPUT_TOKENS = 8192;
const CROSS_CASE_MAX_OUTPUT_TOKENS = 12_000;

type AdapterClass = new (model: string, apiKey: string, endpoint: ProviderEndpoint) => StructuredRunner;

const ADAPTERS: Readonly<Record<AIProviderType, () => Promise<AdapterClass>>> = {
  claude: async () => (await import('../../src/lib/providers/claude')).ClaudeProvider,
  openai: async () => (await import('../../src/lib/providers/openai')).OpenAIProvider,
  gemini: async () => (await import('../../src/lib/providers/gemini')).GeminiProvider,
  openrouter: async () => (await import('../../src/lib/providers/openrouter')).OpenRouterProvider,
};

/** The frozen adapter could not be loaded or constructed, so no provider request was made. */
export class AdapterLoadError extends Error {
  constructor(readonly provider: AIProviderType, cause: unknown) {
    super(`The ${provider} adapter could not be loaded`, { cause });
    this.name = 'AdapterLoadError';
  }
}

/** Loads the frozen adapter once, when first needed, and delegates to it. */
class DeferredAdapter implements StructuredRunner {
  private loaded: Promise<StructuredRunner> | null = null;

  constructor(
    private readonly provider: AIProviderType,
    private readonly model: string,
    private readonly key: string,
    private readonly endpoint: ProviderEndpoint,
  ) {}

  /** Load and construct the adapter; rejects with AdapterLoadError. */
  load(): Promise<StructuredRunner> {
    this.loaded ??= (async () => {
      try {
        const Adapter = await ADAPTERS[this.provider]();
        return new Adapter(this.model, this.key, this.endpoint);
      } catch (error) {
        throw new AdapterLoadError(this.provider, error);
      }
    })();
    return this.loaded;
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    return (await this.load()).structured(request, validate);
  }
}

/** The frozen provider's key from the current Worker env, or null when absent. */
export function providerKeyFromEnv(env: Readonly<Record<string, unknown>>, provider: AIProviderType): string | null {
  const value = env[PROVIDER_KEY_NAMES[provider]];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Native adapter with an explicit model, key and endpoint, loaded and
 * constructed before the start marker so a missing or broken adapter is a
 * known failure with no started attempt and no request.
 */
export function createQueuedRunProvider(
  provider: AIProviderType,
  model: string,
  key: string,
  endpoint: ProviderEndpoint,
): StructuredRunner {
  if (!Object.hasOwn(ADAPTERS, provider)) throw new Error(`Unsupported provider: ${provider}`);
  if (!key) throw new Error(`A ${provider} key is required`);
  return new DeferredAdapter(provider, model, key, endpoint);
}

export async function loadQueuedRunProvider(
  provider: AIProviderType,
  model: string,
  key: string,
  endpoint: ProviderEndpoint,
): Promise<StructuredRunner> {
  const deferred = createQueuedRunProvider(provider, model, key, endpoint) as DeferredAdapter;
  await deferred.load();
  return deferred;
}

/**
 * Classify an exception raised during a 6.0 provider call after the attempt or
 * start marker committed. Network loss, timeout and 5xx settle as `uncertain`
 * (`recovery-required`), never retried automatically.
 */
export function classifyRunException(error: unknown): ClassifiedRunOutcome {
  if (error instanceof AdapterLoadError) {
    return { outcome: { kind: 'failed', failureKind: 'provider' }, reason: 'provider-failure' };
  }
  if (error instanceof ProviderTimeoutError) {
    return { outcome: { kind: 'uncertain' }, reason: 'timeout' };
  }
  if (error instanceof ProviderFailure) {
    switch (error.kind) {
      case 'config':
      case 'rate-limited':
        return { outcome: { kind: 'failed', failureKind: 'provider' }, reason: 'provider-failure' };
      case 'invalid-response':
        return { outcome: { kind: 'failed', failureKind: 'invalid-response' }, reason: 'invalid' };
      case 'unavailable':
        return { outcome: { kind: 'uncertain' }, reason: 'unknown-outcome' };
    }
  }
  return { outcome: { kind: 'uncertain' }, reason: 'unknown-outcome' };
}

export const classifyProviderException = classifyRunException;

/**
 * Run one reading or cross-case comparison over `provider.structured` with no
 * SDK retries. Never throws.
 */
export async function executeQueuedRun(
  provider: StructuredRunner,
  input: RunInput,
  deadlineMs: number,
): Promise<ClassifiedRunOutcome> {
  try {
    if (input.kind === 'reading') {
      const prompt = buildReadingPrompt(input.protocol, input.transcript);
      const { value, execution } = await provider.structured(
        {
          ...prompt,
          schema: readingResponseSchema(input.protocol.reading.codebook),
          schemaName: 'interview_reading',
          effort: ANALYSIS_EFFORT,
          maxOutputTokens: READING_MAX_OUTPUT_TOKENS,
          deadlineMs,
          operation: 'reading',
        },
        (raw) => readingFromReply(raw, input.transcript, input.protocol.reading.codebook),
      );
      if (utf8Bytes(JSON.stringify(value)) > MAX_ROW_BYTES) {
        return { outcome: { kind: 'failed', failureKind: 'too-large' }, reason: 'too-large' };
      }
      return { outcome: { kind: 'reading', reading: value, execution } };
    }

    const prompt = (buildCrossCasePrompt as (study: unknown, interviews: unknown, groups?: unknown) => ReturnType<typeof buildCrossCasePrompt>)(
      input.protocol,
      input.interviews,
      input.groups,
    );
    const { value, execution } = await provider.structured(
      {
        system: prompt.system,
        input: prompt.input,
        schema: crossCaseResponseSchema,
        schemaName: 'cross_case_reading',
        effort: ANALYSIS_EFFORT,
        maxOutputTokens: CROSS_CASE_MAX_OUTPUT_TOKENS,
        deadlineMs,
        operation: 'cross-case',
      },
      (raw) => crossCaseFromReply(raw, prompt.refs),
    );
    if (utf8Bytes(JSON.stringify(value)) > MAX_STORED_AGGREGATE_BYTES) {
      return { outcome: { kind: 'failed', failureKind: 'too-large' }, reason: 'too-large' };
    }
    return { outcome: { kind: 'crossCase', reading: value, execution } };
  } catch (error) {
    return classifyRunException(error);
  }
}
