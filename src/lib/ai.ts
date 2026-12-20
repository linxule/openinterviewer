// AI Provider Abstraction Layer
// Native providers, called directly or through the installation's Cloudflare
// AI Gateway.

import type { AIProviderType } from '@/types';
import { validateInterviewerReply, type InterviewerModelReply } from './providerValidation';
import type { ExplorationProviderInput, ExplorationProviderPayload } from './exploration/types';
import type { Execution, Turn } from './conversation/types';
import type { GuideItem } from './protocol/types';
import type { ReasoningEffort } from './providers/effort';
import { interviewerReplySchema, type ProviderJsonSchema } from './providerSchemas';
import { buildInterviewerPrompt, type InterviewerInput } from './prompts/interview';
import { INTERVIEW_DEADLINE_MS } from './providers/shared';
import type { StimulusImage } from './stimulus/image';

/** One call for a JSON reply. The adapter sends it in its provider's dialect, to the model it was built for. */
export interface StructuredRequest {
  system: string;
  input: string;
  /** Ephemeral image snapshots attached as visual context for this call; never stored. */
  images?: readonly StimulusImage[];
  /** Provider-neutral; the adapter shapes it for its provider (toWireSchema). */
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
 * `asks` is the guide item the reply's message asks or explores, as the model
 * said; non-aspect items are recorded inside `covered`, whereas an `'aspect'`
 * item stays open until listed in `reply.covered`.
 */
export async function interviewerTurn(adapter: AIProvider, input: InterviewerInput): Promise<Served<InterviewerReply> & { asks: string | null }> {
  const { value, execution } = await adapter.structured({
    ...buildInterviewerPrompt(input),
    ...(input.stimulusImage ? { images: [input.stimulusImage] } : {}),
    schema: interviewerReplySchema,
    schemaName: 'interviewer_reply',
    effort: input.protocol.models.interview.effort ?? input.protocol.conversationReasoning,
    maxOutputTokens: INTERVIEWER_MAX_OUTPUT_TOKENS,
    deadlineMs: INTERVIEW_DEADLINE_MS,
    operation: 'interviewer-turn',
  }, validateInterviewerReply);
  return { value: settleInterviewerReply(value, input.protocol.guide), execution, asks: value.ends ? null : value.asks };
}

/**
 * The turn the store records. The model decides whether the reply continues
 * or ends before it writes the words, and only that decision ends an
 * interview: no code reads the text. The item a continuing message asks is
 * recorded in the turn's `covered` with what the participant explained
 * unasked, unless that item is an `'aspect'`, which stays open across
 * follow-up turns until the model lists its id in `covered`.
 */
export function settleInterviewerReply({ ends, asks, ...reply }: InterviewerModelReply, guide: readonly GuideItem[]): InterviewerReply {
  if (ends) return { ...reply, concludes: true };
  const askedAspect = asks !== null && guide.some((item) => item.id === asks && item.kind === 'aspect');
  return { ...reply, covered: [...new Set([...reply.covered, ...(asks === null || askedAspect ? [] : [asks])])], concludes: false };
}

export interface AIProvider {
  /** The one call 6.0 operations make. */
  structured<T>(request: StructuredRequest, validate: (input: unknown) => T): Promise<Served<T>>;

  exploreStudy(
    input: ExplorationProviderInput & { effort?: ReasoningEffort },
    /** Capped at the exploration attempt deadline. */
    deadlineMs?: number,
  ): Promise<ProviderResult<ExplorationProviderPayload>>;
}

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
  interviewerReplySchema,
  explorationResponseSchema,
  followupStudyResponseSchema,
} from './providerSchemas';

export { cleanJSON } from './providers/shared';
