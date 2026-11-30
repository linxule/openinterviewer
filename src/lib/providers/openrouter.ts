import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import { HTTPClient, OpenRouter } from '@openrouter/sdk';
import {
  AIProvider,
  buildInterviewSystemPrompt,
  cleanJSON,
  DEFAULT_EXECUTION_POLICY,
  type ProviderExecutionPolicy,
  type ProviderResult,
} from '../ai';
import { withExactGatewayHeaders, type EffectiveTransport, type ProviderEndpoint } from './endpoint';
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
  DEFAULT_OPENROUTER_MODEL,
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
  explorationPolicy,
  formatInterviewHistory,
  GREETING_DEADLINE_MS,
  INTERVIEW_DEADLINE_MS,
  providerResult,
  singleAttempt,
  SYNTHESIS_DEADLINE_MS,
  synthesisDeadlineMs,
  type AggregateSynthesisPayload,
} from './shared';
import { isKnownProviderModel } from '../providerRegistry';
import { toGeminiResponseSchema } from './gemini';
import { resolveSynthesisModel } from './synthesisModel';

const ROUTING_POLICY = {
  requireParameters: true,
  dataCollection: 'deny' as const,
  zdr: true,
  allowFallbacks: false,
};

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
// These models require reasoning: OpenRouter lists no `none` among their
// supported efforts, so "off" asks for the lowest one they accept.
const REASONING_REQUIRED = /^(?:openai\/gpt-6\.[12]-sol|anthropic\/claude-sonnet-5\.5|google\/gemini-(?:3\.8-flash|4-[a-z]+))(?:$|[-:])/;

/** Google's models reject the same JSON Schema keywords behind OpenRouter as they do natively. */
function wireSchema(model: string, schema: ProviderJsonSchema): ProviderJsonSchema {
  return model.startsWith('google/') ? toGeminiResponseSchema(schema) : schema;
}

export function openRouterReasoningEffort(model: string, enableReasoning: boolean): 'medium' | 'low' | 'none' {
  if (enableReasoning) return 'medium';
  return REASONING_REQUIRED.test(model) ? 'low' : 'none';
}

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
  private readonly transport: EffectiveTransport;

  /**
   * `endpoint` (Cloudflare target): an explicit server URL, so the SDK never
   * reads OPENROUTER_BASE_URL. The SDK has no default headers, so gateway
   * headers are set, exactly, by a beforeRequest hook on its HTTP client.
   * Without it, construction is unchanged.
   */
  constructor(model?: string, apiKey?: string | null, endpoint?: ProviderEndpoint) {
    const key = apiKey !== undefined ? (apiKey || undefined) : process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error('OPENROUTER_API_KEY is required for OpenRouter provider');

    this.transport = endpoint?.transport ?? 'direct';
    if (endpoint) {
      const gatewayHeaders = endpoint.headers;
      const httpClient = Object.keys(gatewayHeaders).length > 0
        ? new HTTPClient().addHook('beforeRequest', (request) => {
          withExactGatewayHeaders(request.headers, gatewayHeaders);
        })
        : undefined;
      this.client = new OpenRouter({
        apiKey: key,
        appTitle: 'OpenInterviewer',
        serverURL: endpoint.baseURL,
        ...(httpClient ? { httpClient } : {}),
      });
    } else {
      this.client = new OpenRouter({ apiKey: key, appTitle: 'OpenInterviewer' });
    }
    this.model = model
      || process.env.OPENROUTER_MODEL
      || process.env.AI_MODEL
      || DEFAULT_OPENROUTER_MODEL;
    if (!isKnownProviderModel('openrouter', this.model)) {
      throw new Error(`Unsupported OpenRouter model: ${this.model}`);
    }
  }

  private async send(options: {
    model: string;
    input: string;
    system?: string;
    schema?: ProviderJsonSchema;
    schemaName?: string;
    enableReasoning?: boolean;
    maxCompletionTokens: number;
    deadlineMs: number;
    operation: string;
    policy?: ProviderExecutionPolicy;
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
            ...(options.enableReasoning !== undefined
              ? { reasoning: { effort: openRouterReasoningEffort(options.model, options.enableReasoning) } }
              : {}),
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
          ...(singleAttempt(this.transport, options.policy) ? { retries: { strategy: 'none' as const } } : {}),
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

  async generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
    currentContext: string,
  ): Promise<AIInterviewResponse> {
    const response = await this.send({
      model: this.model,
      input: formatInterviewHistory(history) || 'PARTICIPANT: Please continue the interview.',
      system: buildInterviewSystemPrompt(
        studyConfig,
        participantProfile,
        questionProgress,
        currentContext,
      ),
      schema: interviewResponseSchema,
      schemaName: 'interview_response',
      enableReasoning: studyConfig.enableReasoning,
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
      maxCompletionTokens: 500,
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
    policy: ProviderExecutionPolicy = DEFAULT_EXECUTION_POLICY,
  ): Promise<ProviderResult<SynthesisResult>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildSynthesisPrompt(history, studyConfig, behaviorData, participantProfile),
      schema: synthesisResponseSchema,
      schemaName: 'interview_synthesis',
      enableReasoning: studyConfig.enableReasoning ?? true,
      maxCompletionTokens: 8192,
      deadlineMs: synthesisDeadlineMs(policy),
      operation: 'synthesis',
      policy,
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
      enableReasoning: studyConfig.enableReasoning ?? true,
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
    policy?: ProviderExecutionPolicy,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const attemptPolicy = explorationPolicy(policy);
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.send({
      model: requestedModel,
      input: buildExplorationPrompt(input),
      system: explorationSystemPrompt,
      schema: explorationResponseSchema,
      schemaName: 'study_exploration',
      enableReasoning: input.studyConfig.enableReasoning ?? true,
      maxCompletionTokens: 12_000,
      deadlineMs: attemptPolicy.deadlineMs,
      operation: 'exploration',
      policy: attemptPolicy,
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
      enableReasoning: parentConfig.enableReasoning ?? true,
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
    return execution('openrouter', requestedModel, resolvedModel, upstream, this.transport);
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
