import type { ExplorationProviderInput, ExplorationProviderPayload } from '../exploration/types';
import OpenAI from 'openai';
import {
  AIProvider,
  buildInterviewSystemPrompt,
  cleanJSON,
  type ProviderResult,
  type Served,
  type StructuredRequest,
} from '../ai';
import { gatewayFetch, type ProviderEndpoint } from './endpoint';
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
import { resolveSynthesisModel } from './synthesisModel';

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

  async generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
  ): Promise<AIInterviewResponse> {
    const response = await this.createResponse({
      model: this.model,
      input: formatInterviewHistory(history) || 'PARTICIPANT: Please continue the interview.',
      instructions: buildInterviewSystemPrompt(
        studyConfig,
        participantProfile,
        questionProgress,
      ),
      schema: interviewResponseSchema,
      schemaName: 'interview_response',
      effort: conversationEffort(studyConfig),
      maxOutputTokens: 4096,
      deadlineMs: INTERVIEW_DEADLINE_MS,
      operation: 'interview',
    });
    return this.parseStructured(response.output_text, 'interview', validateInterviewResponse);
  }

  async getInterviewGreeting(studyConfig: StudyConfig): Promise<string> {
    const response = await this.createResponse({
      model: this.model,
      input: buildGreetingPrompt(studyConfig),
      maxOutputTokens: GREETING_MAX_OUTPUT_TOKENS,
      effort: GREETING_EFFORT,
      deadlineMs: GREETING_DEADLINE_MS,
      operation: 'greeting',
    });
    if (!response.output_text?.trim()) {
      throw new ProviderFailure('invalid-response', 'OpenAI greeting returned no text');
    }
    return response.output_text;
  }

  async synthesizeInterview(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    behaviorData: BehaviorData,
    participantProfile: ParticipantProfile | null,
    deadlineMs?: number,
  ): Promise<ProviderResult<SynthesisResult>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.createResponse({
      model: requestedModel,
      input: buildSynthesisPrompt(history, studyConfig, behaviorData, participantProfile),
      schema: synthesisResponseSchema,
      schemaName: 'interview_synthesis',
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 8192,
      deadlineMs: cappedDeadlineMs(deadlineMs, SYNTHESIS_DEADLINE_MS),
      operation: 'synthesis',
    });
    const value = this.parseStructured(response.output_text, 'synthesis', validateSynthesisResult);
    return providerResult(value, execution('openai', requestedModel, response.model));
  }

  async synthesizeAggregate(
    studyConfig: StudyConfig,
    syntheses: SynthesisResult[],
    interviewCount: number,
  ): Promise<ProviderResult<AggregateSynthesisPayload>> {
    const requestedModel = resolveSynthesisModel(studyConfig);
    const response = await this.createResponse({
      model: requestedModel,
      input: buildAggregateSynthesisPrompt(studyConfig, syntheses, interviewCount),
      schema: aggregateSynthesisResponseSchema,
      schemaName: 'aggregate_synthesis',
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 12_000,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'aggregate-synthesis',
    });
    const value = this.parseStructured(
      response.output_text,
      'aggregate-synthesis',
      validateAggregateSynthesisPayload,
    );
    return providerResult(value, execution('openai', requestedModel, response.model));
  }

  async exploreStudy(
    input: ExplorationProviderInput,
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>> {
    const requestedModel = resolveSynthesisModel(input.studyConfig);
    const response = await this.createResponse({
      model: requestedModel,
      input: buildExplorationPrompt(input),
      instructions: explorationSystemPrompt,
      schema: explorationResponseSchema,
      schemaName: 'study_exploration',
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 12_000,
      deadlineMs: cappedDeadlineMs(deadlineMs, EXPLORATION_ATTEMPT_DEADLINE_MS),
      operation: 'exploration',
    });
    const value = this.parseStructured(response.output_text, 'exploration', validateExplorationPayload);
    return providerResult(value, execution('openai', requestedModel, response.model));
  }

  async generateFollowupStudy(
    parentConfig: StudyConfig,
    synthesis: AggregateSynthesisResult,
  ): Promise<ProviderResult<FollowupStudy>> {
    const requestedModel = resolveSynthesisModel(parentConfig);
    const response = await this.createResponse({
      model: requestedModel,
      input: buildFollowupPrompt(parentConfig, synthesis),
      schema: followupStudyResponseSchema,
      schemaName: 'followup_study',
      effort: ANALYSIS_EFFORT,
      maxOutputTokens: 4096,
      deadlineMs: SYNTHESIS_DEADLINE_MS,
      operation: 'follow-up',
    });
    const value = this.parseStructured(response.output_text, 'follow-up', validateFollowupStudy);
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
