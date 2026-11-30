import type { StudyConfig } from '@/types';

/**
 * How much a model reasons before it answers. The operation and the study
 * decide it, never the model: a participant waits on a conversation turn, so
 * it runs low unless the study asks for more; a greeting always runs low;
 * analysis is queued and runs medium. Every catalog model accepts both levels.
 * No runtime imports: the study form reads these too.
 */
export const REASONING_EFFORTS = ['low', 'medium'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const ANALYSIS_EFFORT: ReasoningEffort = 'medium';
export const GREETING_EFFORT: ReasoningEffort = 'low';

export function conversationEffort(study: Pick<StudyConfig, 'enableReasoning'>): ReasoningEffort {
  return study.enableReasoning === true ? 'medium' : 'low';
}
