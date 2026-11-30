import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import Anthropic from '@anthropic-ai/sdk';
import {
  AIProvider,
  buildInterviewSystemPrompt,
  cleanJSON,
  DEFAULT_EXECUTION_POLICY,
  type ProviderExecutionPolicy,
  type ProviderResult,
} from '../ai';
import { gatewayFetch, type EffectiveTransport, type ProviderEndpoint } from './endpoint';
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
  DEFAULT_CLAUDE_MODEL,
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
  GREETING_DEADLINE_MS,
  INTERVIEW_DEADLINE_MS,
  providerResult,
  singleAttempt,
  SYNTHESIS_DEADLINE_MS,
  synthesisDeadlineMs,
  type AggregateSynthesisPayload,
} from './shared';
import { isKnownProviderModel } from '../providerRegistry';
import { resolveSynthesisModel } from './synthesisModel';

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

function supportsAdaptiveThinking(model: string): boolean {
  return /^claude-(?:sonnet|opus|haiku|fable|mythos)-5(?:$|-)/.test(model)
    || /^claude-(?:sonnet|opus)-4-[678](?:$|-)/.test(model);
}

function usesBetweenToolsThinking(model: string): boolean {
  return /^claude-sonnet-5-5(?:$|-)/.test(model);
}

// Opus 5.5 and every Fable and Mythos 5 model reject both `disabled` and
// `between_tools`: their thinking cannot be turned off.
function thinkingAlwaysOn(model: string): boolean {
  return /^claude-(?:opus-5-5|(?:fable|mythos)-5)(?:$|-)/.test(model);
}

// SDK 0.127.0 has not yet added Sonnet 5.5's documented wire variant. Keep
// the extension local to request construction; old models retain their types.
type ClaudeThinkingConfig = Anthropic.ThinkingConfigParam | { type: 'between_tools' };

export function getClaudeThinkingConfig(
  model: string,
  enableReasoning?: boolean,
): ClaudeThinkingConfig | undefined {
  if (enableReasoning === false && !thinkingAlwaysOn(model)) {
    return { type: usesBetweenToolsThinking(model) ? 'between_tools' : 'disabled' };
  }
  if (supportsAdaptiveThinking(model)) return { type: 'adaptive', display: 'omitted' };
  return undefined;
}

export class ClaudeProvider implements AIProvider {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly transport: EffectiveTransport;

  /**
   * `endpoint` (Cloudflare target): an explicit base URL and headers, and no
   * bearer token, so no SDK environment default is ever read. Gateway
   * headers are made exact on every request (gatewayFetch). Without it,
   * construction is unchanged.
   */
  constructor(model?: string, apiKey?: string | null, endpoint?: ProviderEndpoint) {
    const key = apiKey !== undefined ? (apiKey || undefined) : process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('ANTHROPIC_API_KEY is required for Claude provider');

    this.transport = endpoint?.transport ?? 'direct';
    this.client = endpoint
      ? new Anthropic({
        apiKey: key,
        authToken: null,
        baseURL: endpoint.baseURL,
        ...(Object.keys(endpoint.headers).length > 0
          ? { defaultHeaders: { ...endpoint.headers }, fetch: gatewayFetch(endpoint.headers) }
          : {}),
      })
      : new Anthropic({ apiKey: key });
    this.model = model
      || process.env.CLAUDE_MODEL
      || process.env.AI_MODEL
      || DEFAULT_CLAUDE_MODEL;
    if (!isKnownProviderModel('claude', this.model)) {
      throw new Error(`Unsupported Claude model: ${this.model}`);
    }
  }

  private async createStructured(options: {
    model: string;
    messages: Anthropic.MessageParam[];
    schema: ProviderJsonSchema;
    system?: string;
    enableReasoning?: boolean;
    maxTokens: number;
    deadlineMs: number;
    operation: string;
    policy?: ProviderExecutionPolicy;
  }) {
    const thinking = getClaudeThinkingConfig(options.model, options.enableReasoning);
    try {
      return await withProviderDeadline(options.deadlineMs, (signal) =>
        this.client.messages.create({
          model: options.model,
          max_tokens: options.maxTokens,
          messages: options.messages,
          ...(options.system ? { system: options.system } : {}),
          ...(thinking ? { thinking: thinking as Anthropic.ThinkingConfigParam } : {}),
          output_config: {
            format: {
              type: 'json_schema',
              schema: claudeOutputSchema(options.schema),
            },
          },
        }, {
          signal,
          timeout: options.deadlineMs,
          // Anthropic SDK 0.125.0 per-call RequestOptions.maxRetries (client.js makeRequest).
          ...(singleAttempt(this.transport, options.policy) ? { maxRetries: 0 } : {}),
        })
      );
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('claude', options.operation, error);
    }
  }

  async generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
    currentContext: string,
  ): Promise<AIInterviewResponse> {
    const response = await this.createStructured({
      model: this.model,
      messages: this.toMessages(history),
      schema: interviewResponseSchema,
      system: buildInterviewSystemPrompt(
        studyConfig,
        participantProfile,
        questionProgress,
        currentContext,
      ),
      enableReasoning: studyConfig.enableReasoning,
      maxTokens: 4096,
      deadlineMs: INTERVIEW_DEADLINE_MS,
      operation: 'interview',
    });
    return this.parseStructured(response, 'interview', validateInterviewResponse);
  }

  async getInterviewGreeting(studyConfig: StudyConfig): Promise<string> {
    let response;
    try {
      response = await withProviderDeadline(GREETING_DEADLINE_MS, (signal) =>
        this.client.messages.create({
          model: this.model,
          max_tokens: 300,
          messages: [{ role: 'user', content: buildGreetingPrompt(studyConfig) }],
        }, {
          signal,
          timeout: GREETING_DEADLINE_MS,
          ...(singleAttempt(this.transport) ? { maxRetries: 0 } : {}),
        })
      );
    } catch (error) {
      if (error instanceof ProviderTimeoutError || error instanceof ProviderFailure) throw error;
      throw providerCallError('claude', 'greeting', error);
    }

    const text = this.responseText(response);
    if (!text) throw new ProviderFailure('invalid-response', 'Claude greeting returned no text');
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
    const response = await this.createStructured({
      model: requestedModel,
      messages: [{
        role: 'user',
        content: buildSynthesisPrompt(history, studyConfig, behaviorData, participantProfile),
      }],
      schema: synthesisResponseSchema,
      enableReasoning: studyConfig.enableReasoning ?? true,
      maxTokens: 8192,
      deadlineMs: synthesisDeadlineMs(policy),
      operation: 'synthesis',
      policy,
    });
    const value = this.parseStructured(response, 'synthesis', validateSynthesisResult);
    return providerResult(value, execution('claude', requestedModel, response.model, undefined, this.transport));
  }

  async synthesizeAggregate(
    studyConfig: StudyConfig,
    syntheses: SynthesisResult[],
    interviewCount: number,
  ): Promise<ProviderResult<AggregateSynthesisPayload>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.createStructured({
      model: requestedModel,
      messages: [{
        role: 'user',
        content: buildAggregateSynthesisPrompt(studyConfig, syntheses, interviewCount),
      }],
      schema: aggregateSynthesisResponseSchema,
      enableReasoning: studyConfig.enableReasoning ?? true,
      maxTokens: 12_000,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'aggregate-synthesis',
    });
    const value = this.parseStructured(
      response,
      'aggregate-synthesis',
      validateAggregateSynthesisPayload,
    );
    return providerResult(value, execution('claude', requestedModel, response.model, undefined, this.transport));
  }

  async exploreStudy(
    input: ExplorationProviderInput,
    policy?: ProviderExecutionPolicy,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const attemptPolicy = explorationPolicy(policy);
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.createStructured({
      model: requestedModel,
      messages: [{ role: 'user', content: buildExplorationPrompt(input) }],
      system: explorationSystemPrompt,
      schema: explorationResponseSchema,
      enableReasoning: input.studyConfig.enableReasoning ?? true,
      maxTokens: 12_000,
      deadlineMs: attemptPolicy.deadlineMs,
      operation: 'exploration',
      policy: attemptPolicy,
    });
    const value = this.parseStructured(response, 'exploration', validateExplorationPayload);
    return providerResult(value, execution('claude', requestedModel, response.model, undefined, this.transport));
  }

  async generateFollowupStudy(
    parentConfig: StudyConfig,
    synthesis: AggregateSynthesisResult,
  ): Promise<ProviderResult<FollowupStudy>> {
    const requestedModel = resolveSynthesisModel(parentConfig);
    const response = await this.createStructured({
      model: requestedModel,
      messages: [{ role: 'user', content: buildFollowupPrompt(parentConfig, synthesis) }],
      schema: followupStudyResponseSchema,
      enableReasoning: parentConfig.enableReasoning ?? true,
      maxTokens: 4096,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'follow-up',
    });
    const value = this.parseStructured(response, 'follow-up', validateFollowupStudy);
    return providerResult(value, execution('claude', requestedModel, response.model, undefined, this.transport));
  }

  private toMessages(history: InterviewMessage[]): Anthropic.MessageParam[] {
    if (history.length === 0) {
      return [{ role: 'user', content: 'Please continue the interview.' }];
    }
    return history.map((message) => ({
      role: message.role === 'ai' ? 'assistant' : 'user',
      content: message.role === 'system' ? `[System event] ${message.content}` : message.content,
    }));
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
