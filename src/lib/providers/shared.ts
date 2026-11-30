import type { ProviderExecution, ProviderResult } from '../ai';
import type { Execution } from '../conversation/types';
import { RELEASE } from '../release';
import type { AIProviderType, AggregateSynthesisProviderPayload, AggregateSynthesisResult, StudyConfig } from '@/types';
import type { FollowupStudy } from '../providerValidation';
import { ProviderFailure } from '../providerErrors';
import { validBoundedText } from '../providerRegistry';

export const GREETING_DEADLINE_MS = 30_000;
export const INTERVIEW_DEADLINE_MS = 60_000;
export const SYNTHESIS_DEADLINE_MS = 120_000;
export const GREETING_MAX_OUTPUT_TOKENS = 1500;

export type AggregateSynthesisPayload = AggregateSynthesisProviderPayload;

/** A caller's deadline, never longer than the operation's own. */
export function cappedDeadlineMs(requested: number | undefined, maximum: number): number {
  if (requested === undefined) return maximum;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new Error('A provider deadline must be a positive integer');
  }
  return Math.min(requested, maximum);
}

export function providerResult<T>(
  value: T,
  execution: ProviderExecution,
): ProviderResult<T> {
  return { value, execution };
}

/**
 * The only producer of provenance, so a stored record's provider fields are
 * valid by construction: the reported model and route are bounded here
 * (`validBoundedText`, 200 characters). The requested model is the study's,
 * bounded when it was saved. Every endpoint the application builds is the
 * installation's Cloudflare AI Gateway (`providerEndpoint`).
 */
export function execution(
  provider: AIProviderType,
  requestedModel: string,
  responseModel?: string | null,
  routedProvider?: string | null,
): ProviderExecution {
  const model = typeof responseModel === 'string' ? responseModel.trim() : '';
  if (!model) {
    throw new ProviderFailure('invalid-response', `${provider} response omitted its resolved model`);
  }
  const routed = routedProvider?.trim();
  if (!validBoundedText(model) || (routed && !validBoundedText(routed))) {
    throw new ProviderFailure('invalid-response', `${provider} response named a model or route too long to record`);
  }
  return {
    provider,
    requestedModel,
    model,
    ...(routed ? { routedProvider: routed } : {}),
    aiTransport: 'cloudflare-gateway',
  };
}

/** A name a response gave, if it is one the store can record: trimmed, non-empty, at most 200 characters. */
function recordable(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : null;
  return validBoundedText(trimmed) ? trimmed : null;
}

/**
 * What made a reply: this build, and the model and route its response named.
 * A response that names neither, or a value too long to record, gives null;
 * the reply is kept whatever its metadata says.
 */
export function servedExecution(responseModel: unknown, routedProvider: unknown): Execution {
  return { release: RELEASE, model: recordable(responseModel), routedProvider: recordable(routedProvider) };
}

export function formatInterviewHistory(history: ReadonlyArray<{ role: string; content: string }>): string {
  return history
    .map((message) => {
      const speaker = message.role === 'ai'
        ? 'INTERVIEWER'
        : message.role === 'system'
          ? 'SYSTEM EVENT'
          : 'PARTICIPANT';
      return `${speaker}: ${message.content}`;
    })
    .join('\n\n');
}

export function buildFollowupPrompt(
  parentConfig: StudyConfig,
  synthesis: AggregateSynthesisResult,
): string {
  return `You are helping design a follow-up research study.

PARENT STUDY: "${parentConfig.name}"
PARENT SUMMARY: ${synthesis.bottomLine}

KEY FINDINGS:
${synthesis.keyFindings.map((finding, index) => `${index + 1}. ${finding}`).join('\n')}

RESEARCH IMPLICATIONS:
${synthesis.researchImplications.map((implication, index) => `${index + 1}. ${implication}`).join('\n') || 'None specified'}

DIVERGENT VIEWS:
${synthesis.divergentViews.map((view) => `- ${view.topic}: "${view.viewA}" vs "${view.viewB}"`).join('\n') || 'None identified'}

Generate a follow-up study that digs deeper into gaps or tensions found. The
follow-up should explore unanswered questions or interesting patterns from the
original study.`;
}

export type FollowupPayload = FollowupStudy;
