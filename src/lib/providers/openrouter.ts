import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import { HTTPClient, OpenRouter } from '@openrouter/sdk';
import {
  AIProvider,
  buildInterviewSystemPrompt,
  cleanJSON,
  type ProviderResult,
  type Served,
  type StructuredRequest,
} from '../ai';
import { withExactGatewayHeaders, type ProviderEndpoint } from './endpoint';
import {
  buildAggregateSynthesisPrompt,
  buildExplorationPrompt,
  explorationSystemPrompt,
  buildGreetingPrompt,
  buildSynthesisPrompt,
} from '../prompts';
import {
  type AggregateSynthesisResult,
  type AIInterviewResponse,
  type BehaviorData,
  type InterviewMessage,
  type ParticipantProfile,
  type QuestionProgress,
  type StudyConfig,
  type SynthesisResult,
} from '@/types';
import {
  ProviderFailure,
  ProviderTimeoutError,
  logProviderFailure,
  providerCallError,
  withProviderDeadline,
} from '../providerErrors';
import {
  validateAggregateSynthesisPayload,
  validateExplorationPayload,
  validateFollowupStudy,
  validateInterviewResponse,
  validateSynthesisResult,
  type FollowupStudy,
} from '../providerValidation';
import {
  aggregateSynthesisResponseSchema,
  explorationResponseSchema,
  followupStudyResponseSchema,
  interviewResponseSchema,
  synthesisResponseSchema,
  type ProviderJsonSchema,
} from '../providerSchemas';
import {
  buildFollowupPrompt,
  execution,
  cappedDeadlineMs,
  GREETING_MAX_OUTPUT_TOKENS,
  formatInterviewHistory,
  GREETING_DEADLINE_MS,
  INTERVIEW_DEADLINE_MS,
  providerResult,
  servedExecution,
  SYNTHESIS_DEADLINE_MS,
  type AggregateSynthesisPayload,
} from './shared';
import { ANALYSIS_EFFORT, conversationEffort, GREETING_EFFORT, type ReasoningEffort } from './effort';
import { EXPLORATION_ATTEMPT_DEADLINE_MS } from '../exploration/types';
import { isListedModel } from '../providerRegistry';
import { toGeminiResponseSchema } from './gemini';
import { claudeOutputSchema } from './claude';
import { resolveSynthesisModel } from './synthesisModel';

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

/** A model behind OpenRouter rejects the same JSON Schema forms as it does natively. */
function wireSchema(model: string, schema: ProviderJsonSchema): ProviderJsonSchema {
  if (model.startsWith('google/')) return toGeminiResponseSchema(schema);
  if (model.startsWith('anthropic/')) return claudeOutputSchema(schema);
  return schema;
}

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

export class OpenRouterProvider implements AIProvider {
  private readonly client: OpenRouter;
  private readonly model: string;

  /**
   * An explicit server URL, so the SDK never reads OPENROUTER_BASE_URL. The
   * SDK has no default headers, so gateway headers are set, exactly, by a
   * beforeRequest hook on its HTTP client.
   */
  constructor(model: string, apiKey: string, endpoint: ProviderEndpoint) {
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
    this.model = model;
  }

  private async send(options: {
    model: string;
    input: string;
    system?: string;
    schema?: ProviderJsonSchema;
    schemaName?: string;
    effort: ReasoningEffort;
    maxCompletionTokens: number;
    deadlineMs: number;
    operation: string;
  }): Promise<OpenRouterChatResponse> {
    const messages = [
      ...(options.system ? [{ role: 'system' as const, content: options.system }] : []),
      { role: 'user' as const, content: options.input },
    ];

    try {
      const response = await withProviderDeadline(options.deadlineMs, (signal) =>
        this.client.chat.send({
          xOpenRouterMetadata: 'enabled',
          chatRequest: {
            model: options.model,
            messages,
            stream: false,
            maxCompletionTokens: options.maxCompletionTokens,
            provider: ROUTING_POLICY,
            ...reasoningMember(options.model, options.effort),
            ...(options.schema
              ? {
                  responseFormat: {
                    type: 'json_schema' as const,
                    jsonSchema: {
                      name: options.schemaName || 'openinterviewer_response',
                      schema: wireSchema(options.model, options.schema),
                      strict: true,
                    },
                  },
                }
              : {}),
          },
        }, {
          signal,
          timeoutMs: options.deadlineMs,
          // @openrouter/sdk 1.2.117 per-call RequestOptions.retries (lib/retries RetryConfig).
          retries: { strategy: 'none' as const },
        })
      );
      if (!('choices' in response)) {
        throw new ProviderFailure('invalid-response', 'OpenRouter returned a stream unexpectedly');
      }
      return response as OpenRouterChatResponse;
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('openrouter', options.operation, error);
    }
  }

  async structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>> {
    const response = await this.send({
      model: this.model,
      input: request.input,
      system: request.system,
      schema: request.schema,
      schemaName: request.schemaName,
      effort: request.effort,
      maxCompletionTokens: request.maxOutputTokens,
      deadlineMs: request.deadlineMs,
      operation: request.operation,
    });
    return {
      value: this.parseStructured(response, request.operation, validate),
      execution: servedExecution(
        response.choices[0]?.message.model || response.model,
        upstreamProvider(response.openrouterMetadata),
      ),
    };
  }

  async generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
  ): Promise<AIInterviewResponse> {
    const response = await this.send({
      model: this.model,
      input: formatInterviewHistory(history) || 'PARTICIPANT: Please continue the interview.',
      system: buildInterviewSystemPrompt(
        studyConfig,
        participantProfile,
        questionProgress,
      ),
      schema: interviewResponseSchema,
      schemaName: 'interview_response',
      effort: conversationEffort(studyConfig),
      maxCompletionTokens: 4096,
      deadlineMs: INTERVIEW_DEADLINE_MS,
      operation: 'interview',
    });
    return this.parseStructured(response, 'interview', validateInterviewResponse);
  }

  async getInterviewGreeting(studyConfig: StudyConfig): Promise<string> {
    const response = await this.send({
      model: this.model,
      input: buildGreetingPrompt(studyConfig),
      maxCompletionTokens: GREETING_MAX_OUTPUT_TOKENS,
      effort: GREETING_EFFORT,
      deadlineMs: GREETING_DEADLINE_MS,
      operation: 'greeting',
    });
    const text = this.responseText(response);
    if (!text) throw new ProviderFailure('invalid-response', 'OpenRouter greeting returned no text');
    return text;
  }

  async synthesizeInterview(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    behaviorData: BehaviorData,
    participantProfile: ParticipantProfile | null,
    deadlineMs?: number,
  ): Promise<ProviderResult<SynthesisResult>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildSynthesisPrompt(history, studyConfig, behaviorData, participantProfile),
      schema: synthesisResponseSchema,
      schemaName: 'interview_synthesis',
      effort: ANALYSIS_EFFORT,
      maxCompletionTokens: 8192,
      deadlineMs: cappedDeadlineMs(deadlineMs, SYNTHESIS_DEADLINE_MS),
      operation: 'synthesis',
    });
    const value = this.parseStructured(response, 'synthesis', validateSynthesisResult);
    return providerResult(value, this.executionFor(response, requestedModel));
  }

  async synthesizeAggregate(
    studyConfig: StudyConfig,
    syntheses: SynthesisResult[],
    interviewCount: number,
  ): Promise<ProviderResult<AggregateSynthesisPayload>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildAggregateSynthesisPrompt(studyConfig, syntheses, interviewCount),
      schema: aggregateSynthesisResponseSchema,
      schemaName: 'aggregate_synthesis',
      effort: ANALYSIS_EFFORT,
      maxCompletionTokens: 12_000,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'aggregate-synthesis',
    });
    const value = this.parseStructured(
      response,
      'aggregate-synthesis',
      validateAggregateSynthesisPayload,
    );
    return providerResult(value, this.executionFor(response, requestedModel));
  }

  async exploreStudy(
    input: ExplorationProviderInput,
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildExplorationPrompt(input),
      system: explorationSystemPrompt,
      schema: explorationResponseSchema,
      schemaName: 'study_exploration',
      effort: ANALYSIS_EFFORT,
      maxCompletionTokens: 12_000,
      deadlineMs: cappedDeadlineMs(deadlineMs, EXPLORATION_ATTEMPT_DEADLINE_MS),
      operation: 'exploration',
    });
    const value = this.parseStructured(response, 'exploration', validateExplorationPayload);
    return providerResult(value, this.executionFor(response, requestedModel));
  }

  async generateFollowupStudy(
    parentConfig: StudyConfig,
    synthesis: AggregateSynthesisResult,
  ): Promise<ProviderResult<FollowupStudy>> {
    const requestedModel = resolveSynthesisModel(parentConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildFollowupPrompt(parentConfig, synthesis),
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: ANALYSIS_EFFORT,
      maxCompletionTokens: 4096,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'follow-up',
    });
    const value = this.parseStructured(response, 'follow-up', validateFollowupStudy);
    return providerResult(value, this.executionFor(response, requestedModel));
  }

  private responseText(response: OpenRouterChatResponse): string | undefined {
    const content = response.choices[0]?.message.content;
    return typeof content === 'string' ? content : undefined;
  }

  private executionFor(response: OpenRouterChatResponse, requestedModel: string) {
    const resolvedModel = response.choices[0]?.message.model || response.model;
    const upstream = upstreamProvider(response.openrouterMetadata);
    if (!upstream) {
      throw new ProviderFailure(
        'invalid-response',
        'OpenRouter response did not identify the upstream provider',
      );
    }
    return execution('openrouter', requestedModel, resolvedModel, upstream);
  }

  private parseStructured<T>(
    response: OpenRouterChatResponse,
    operation: string,
    validate: (input: unknown) => T,
  ): T {
    const text = this.responseText(response);
    if (!text) {
      throw new ProviderFailure('invalid-response', `OpenRouter ${operation} returned no text`);
    }
    try {
      return validate(JSON.parse(cleanJSON(text)));
    } catch (error) {
      logProviderFailure('openrouter', `${operation}-parse`, error);
      throw new ProviderFailure(
        'invalid-response',
        `OpenRouter ${operation} returned unparseable or malformed JSON`,
        error,
      );
    }
  }
}
