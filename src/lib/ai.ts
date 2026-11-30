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
import { validateInterviewerReply, type InterviewerModelReply } from './providerValidation';
import type { ExplorationProviderInput, ExplorationProviderPayload } from './exploration/types';
import type { Execution, Turn } from './conversation/types';
import type { ReasoningEffort } from './providers/effort';
import { interviewerReplySchema, type ProviderJsonSchema } from './providerSchemas';
import { buildInterviewerPrompt, type InterviewerInput } from './prompts/interview';
import { INTERVIEW_DEADLINE_MS } from './providers/shared';

// Re-export prompts from centralized location
// See src/lib/prompts/ for customization
export {
  buildInterviewSystemPrompt,
  getAIBehaviorInstruction,
  formatProfileFields
} from './prompts';

/** One call for a JSON reply. The adapter sends it in its provider's dialect, to the model it was built for. */
export interface StructuredRequest {
  system: string;
  input: string;
  /** Provider-neutral; the adapter shapes it for its provider (see each adapter's schema function). */
  schema: ProviderJsonSchema;
  schemaName: string;
  effort: ReasoningEffort;
  maxOutputTokens: number;
  deadlineMs: number;
  /** Names the call in provider failure logs. */
  operation: string;
}

/** A validated reply and what made it. */
export interface Served<T> {
  value: T;
  execution: Execution;
}

type InterviewerTurn = Extract<Turn, { role: 'interviewer' }>;

/** The interviewer's reply as the store records it on a turn. */
export type InterviewerReply = Pick<InterviewerTurn, 'text' | 'covered' | 'revisit' | 'profile' | 'concludes'>;

const INTERVIEWER_MAX_OUTPUT_TOKENS = 4096;

/**
 * One interviewer turn, the opening included: the prompt built from the
 * revision, the turns so far and the guide state, sent once with no retry.
 * `adapter` is built for the revision's `models.interview` (providerFor).
 * `asks` is the guide item the reply's message asks, as the model said; the
 * stored turn carries it inside `covered`.
 */
export async function interviewerTurn(adapter: AIProvider, input: InterviewerInput): Promise<Served<InterviewerReply> & { asks: string | null }> {
  const { value, execution } = await adapter.structured({
    ...buildInterviewerPrompt(input),
    schema: interviewerReplySchema,
    schemaName: 'interviewer_reply',
    effort: input.protocol.conversationReasoning,
    maxOutputTokens: INTERVIEWER_MAX_OUTPUT_TOKENS,
    deadlineMs: INTERVIEW_DEADLINE_MS,
    operation: 'interviewer-turn',
  }, validateInterviewerReply);
  return { value: settleInterviewerReply(value), execution, asks: value.ends ? null : value.asks };
}

/**
 * The turn the store records. The model decides whether the reply continues
 * or ends before it writes the words, and only that decision ends an
 * interview: no code reads the text. The item a continuing message asks is
 * recorded in the turn's `covered` with what the participant explained
 * unasked, so either way it is not asked again.
 */
export function settleInterviewerReply({ ends, asks, ...reply }: InterviewerModelReply): InterviewerReply {
  if (ends) return { ...reply, concludes: true };
  return { ...reply, covered: [...new Set([...reply.covered, ...(asks === null ? [] : [asks])])], concludes: false };
}

// Provider interface for interview AI
export interface AIProvider {
  /** The one call 6.0 operations make. */
  structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>>;

  generateInterviewResponse(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    participantProfile: ParticipantProfile | null,
    questionProgress: QuestionProgress,
  ): Promise<AIInterviewResponse>;

  getInterviewGreeting(studyConfig: StudyConfig): Promise<string>;

  synthesizeInterview(
    history: InterviewMessage[],
    studyConfig: StudyConfig,
    behaviorData: BehaviorData,
    participantProfile: ParticipantProfile | null,
    /** Capped at the synthesis deadline; one attempt, as every provider call. */
    deadlineMs?: number
  ): Promise<ProviderResult<SynthesisResult>>;

  synthesizeAggregate(
    studyConfig: StudyConfig,
    syntheses: SynthesisResult[],
    interviewCount: number
  ): Promise<ProviderResult<AggregateSynthesisProviderPayload>>;

  exploreStudy(
    input: ExplorationProviderInput,
    /** Capped at the exploration attempt deadline. */
    deadlineMs?: number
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
  /** Every request goes through the installation's Cloudflare AI Gateway. */
  aiTransport: 'cloudflare-gateway';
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
