// Queued synthesis execution. Constructs the frozen generation's
// native adapter with an explicit key, model and endpoint, runs exactly one synthesis
// request within the queued deadline, and classifies the outcome.
// Never consults study defaults, deployment model overrides or env fallbacks.
//
// Adapters load on first use. Each is reached only through a literal dynamic
// import, so the Worker bundle keeps it and its SDK in lazily initialized
// modules: an isolate evaluates one SDK when a queued job for that provider
// executes, never at startup.

import type { AIProvider, Served, StructuredRequest, Synthesizer } from '../../src/lib/ai';
import { ProviderFailure, ProviderTimeoutError } from '../../src/lib/providerErrors';
import { PROVIDER_KEY_NAMES } from '../../src/lib/providerRegistry';
import { validateSynthesisResult } from '../../src/lib/providerValidation';
import { executionProvenance } from '../../src/lib/synthesisProvenance';
import type { RequestLogReason } from '../../src/lib/requestLog';
import {
  MAX_ATTACHED_SYNTHESIS_BYTES,
  type ClaimedAnalysisInputs,
  type FinishAnalysisJobInput,
} from '../../src/lib/storage/analysisProtocol';
import type { RunInput, RunOutcome } from '../../src/lib/storage/methods';
import type {
  AIProviderType,
  BehaviorData,
  InterviewMessage,
  ParticipantProfile,
  StudyConfig,
} from '../../src/types';
import { serializedBytes, utf8Bytes } from '../../src/lib/byteSize';
import { ANALYSIS_EFFORT } from '../../src/lib/providers/effort';
import type { ProviderEndpoint } from '../../src/lib/providers/endpoint';
import { buildCrossCasePrompt, buildReadingPrompt } from '../../src/lib/prompts/reading';
import { crossCaseFromReply } from '../../src/lib/reading/crossCase';
import { readingFromReply } from '../../src/lib/reading/passages';
import { crossCaseResponseSchema, readingResponseSchema } from '../../src/lib/reading/schemas';
import { MAX_STORED_AGGREGATE_BYTES } from '../workspace/reads';
import { MAX_ROW_BYTES } from '../workspace/studies';

export type JobOutcome = FinishAnalysisJobInput['outcome'];
export type ClassifiedOutcome = { outcome: JobOutcome; reason?: RequestLogReason };
export type StructuredRunner = Pick<AIProvider, 'structured'>;
export type ClassifiedRunOutcome = { outcome: RunOutcome; reason?: RequestLogReason };

const READING_MAX_OUTPUT_TOKENS = 8192;
const CROSS_CASE_MAX_OUTPUT_TOKENS = 12_000;

type QueuedAdapter = Synthesizer & StructuredRunner;
type AdapterClass = new (model: string, apiKey: string, endpoint: ProviderEndpoint) => QueuedAdapter;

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
class DeferredAdapter implements QueuedAdapter {
  private loaded: Promise<QueuedAdapter> | null = null;

  constructor(
    private readonly provider: AIProviderType,
    private readonly model: string,
    private readonly key: string,
    private readonly endpoint: ProviderEndpoint,
  ) {}

  /** Load and construct the adapter; rejects with AdapterLoadError. */
  load(): Promise<QueuedAdapter> {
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

  async synthesizeInterview(...args: Parameters<Synthesizer['synthesizeInterview']>) {
    return (await this.load()).synthesizeInterview(...args);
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
 * Native adapter with an explicit model, key and endpoint (the adapter never
 * reads an SDK environment default). Throws synchronously, before any start
 * marker or provider request, for an unknown provider or a missing key. The
 * model is the frozen one as recorded: a model the provider no longer serves
 * is the provider's own rejection, after the start marker.
 */
export function createQueuedSynthesisProvider(
  provider: AIProviderType,
  model: string,
  key: string,
  endpoint: ProviderEndpoint,
): Synthesizer {
  if (!Object.hasOwn(ADAPTERS, provider)) throw new Error(`Unsupported provider: ${provider}`);
  if (!key) throw new Error(`A ${provider} key is required`);
  return new DeferredAdapter(provider, model, key, endpoint);
}

/**
 * createQueuedSynthesisProvider, then load and construct the frozen adapter,
 * so the consumer can do both before the start marker: a missing or broken
 * adapter is then a known failure with no started attempt and no request.
 */
export async function loadQueuedSynthesisProvider(
  provider: AIProviderType,
  model: string,
  key: string,
  endpoint: ProviderEndpoint,
): Promise<Synthesizer> {
  const deferred = createQueuedSynthesisProvider(provider, model, key, endpoint) as DeferredAdapter;
  await deferred.load();
  return deferred;
}

export async function loadQueuedRunProvider(
  provider: AIProviderType,
  model: string,
  key: string,
  endpoint: ProviderEndpoint,
): Promise<StructuredRunner> {
  const deferred = createQueuedSynthesisProvider(provider, model, key, endpoint) as DeferredAdapter;
  await deferred.load();
  return deferred;
}

/**
 * Classify a provider exception raised after the start marker committed.
 * Only rejections made before generation (configuration, rate limit) and
 * returned output are known failures. Timeout, abort, transport failure, 5xx
 * and anything unrecognized leave the paid outcome uncertain.
 */
export function classifyProviderException(error: unknown): ClassifiedOutcome {
  if (error instanceof AdapterLoadError) {
    // No adapter, so no request: a known configuration failure, never uncertain.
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
        return { outcome: { kind: 'failed', failureKind: 'invalid-output' }, reason: 'invalid' };
      case 'unavailable':
        return { outcome: { kind: 'uncertain' }, reason: 'unknown-outcome' };
    }
  }
  return { outcome: { kind: 'uncertain' }, reason: 'unknown-outcome' };
}

/**
 * Run one synthesis for the claimed generation. Never throws. The deadline
 * bounds the provider request; the consumer loads the adapter before the
 * start marker (loadQueuedSynthesisProvider).
 */
export async function executeQueuedSynthesis(
  provider: Synthesizer,
  inputs: ClaimedAnalysisInputs,
  deadlineMs: number,
): Promise<ClassifiedOutcome> {
  const { frozen, interview } = inputs;
  const studyConfig: StudyConfig = {
    ...frozen.studyConfig,
    aiProvider: frozen.requestedProvider,
    aiModel: frozen.requestedModel,
  };
  let result;
  try {
    result = await provider.synthesizeInterview(
      interview.transcript as InterviewMessage[],
      studyConfig,
      interview.behaviorData as BehaviorData,
      interview.participantProfile as ParticipantProfile | null,
      deadlineMs,
    );
  } catch (error) {
    return classifyProviderException(error);
  }
  let synthesis;
  try {
    synthesis = validateSynthesisResult(result.value);
  } catch {
    return { outcome: { kind: 'failed', failureKind: 'invalid-output' }, reason: 'invalid' };
  }
  if (serializedBytes(synthesis) > MAX_ATTACHED_SYNTHESIS_BYTES) {
    return { outcome: { kind: 'failed', failureKind: 'too-large' }, reason: 'too-large' };
  }
  return { outcome: { kind: 'complete', synthesis, provenance: executionProvenance(result.execution) } };
}

/**
 * Classify an exception raised during a 6.0 reading or comparison run after
 * the start marker committed. Network loss, timeout and 5xx settle as
 * `uncertain` (`recovery-required`), never retried automatically.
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

    const prompt = buildCrossCasePrompt(input.protocol, input.interviews);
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
