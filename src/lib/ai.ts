// AI Provider Abstraction Layer
// Native providers, called directly or through the installation's Cloudflare
// AI Gateway.

import {
  StudyConfig,
  ParticipantProfile,
  InterviewMessage,
  SynthesisResult,
  BehaviorData,
  AIInterviewResponse,
  QuestionProgress,
  AggregateSynthesisResult,
  AggregateSynthesisProviderPayload,
  AIProviderType,
} from '@/types';
import type { FollowupStudy } from './providerValidation';
import type { ExplorationProviderInput, ExplorationProviderPayload } from './exploration/types';

// Re-export prompts from centralized location
// See src/lib/prompts/ for customization
export {
  buildInterviewSystemPrompt,
  getAIBehaviorInstruction,
  formatProfileFields
} from './prompts';

/**
 * How one provider call may execute. `default` keeps every existing path
 * (participant greeting/interview, synchronous Node analysis, aggregate,
 * follow-up) exactly as before, including each SDK's own retries.
 * `queued-synthesis` is the durable Cloudflare analysis policy: one
 * outbound HTTP request with SDK retries disabled per call, no fallback or
 * repair request, and an explicit deadline no longer than the synthesis
 * deadline. `exploration` applies the same single-attempt boundary to study
 * questions; an adapter may not repair or retry an invalid generated answer.
 */
export type ProviderExecutionPolicy =
  | { kind: 'default' }
  | { kind: 'queued-synthesis'; deadlineMs: number }
  | { kind: 'exploration'; deadlineMs: number };

export const DEFAULT_EXECUTION_POLICY: ProviderExecutionPolicy = { kind: 'default' };

// Provider interface for interview AI
export interface AIProvider {
  generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
    currentContext: string
  ): Promise<AIInterviewResponse>;

  getInterviewGreeting(studyConfig: StudyConfig): Promise<string>;

  synthesizeInterview(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    behaviorData: BehaviorData,
    participantProfile: ParticipantProfile | null,
    policy?: ProviderExecutionPolicy
  ): Promise<ProviderResult<SynthesisResult>>;

  synthesizeAggregate(
    studyConfig: StudyConfig,
    syntheses: SynthesisResult[],
    interviewCount: number
  ): Promise<ProviderResult<AggregateSynthesisProviderPayload>>;

  exploreStudy(
    input: ExplorationProviderInput,
    policy?: ProviderExecutionPolicy
  ): Promise<ProviderResult<ExplorationProviderPayload>>;

  generateFollowupStudy(
    parentConfig: StudyConfig,
    synthesis: AggregateSynthesisResult
  ): Promise<ProviderResult<FollowupStudy>>;
}

/** The one capability the Queue consumer uses. */
export type Synthesizer = Pick<AIProvider, 'synthesizeInterview'>;

export interface ProviderExecution {
  provider: AIProviderType;
  requestedModel: string;
  model: string;
  routedProvider?: string;
  /** Set only when the request went through the Cloudflare AI Gateway. */
  aiTransport?: 'cloudflare-gateway';
}

export interface ProviderResult<T> {
  value: T;
  execution: ProviderExecution;
}

export {
  interviewResponseSchema,
  synthesisResponseSchema,
  aggregateSynthesisResponseSchema,
  explorationResponseSchema,
  followupStudyResponseSchema,
} from './providerSchemas';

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
