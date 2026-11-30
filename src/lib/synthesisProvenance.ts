import type { AIProviderType } from '@/types';
import type { ProviderExecution } from './ai';
import { isProviderType } from './providers/synthesisModel';

/**
 * The shape of server-generated interview, aggregate and follow-up provenance:
 * a provider this version supports, the requested model and the model that
 * actually produced the output, and its route when used, as the adapter
 * reported them.
 */
export interface SynthesisProvenance {
  aiProvider: AIProviderType;
  aiModel: string;
  requestedAiModel: string;
  routedProvider?: string;
  /**
   * Present only when the request went through Cloudflare AI Gateway. It
   * names the transport, not a provider: the model is still the one the
   * provider reported and `routedProvider` keeps its meaning.
   */
  aiTransport?: 'cloudflare-gateway';
}

export function validBoundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
}

type ProvenanceFields = {
  aiProvider: unknown;
  aiModel: unknown;
  requestedAiModel?: unknown;
  routedProvider?: unknown;
  aiTransport?: unknown;
};

export function validateProvenance(value: ProvenanceFields): SynthesisProvenance | null {
  if (!validBoundedText(value.aiModel)
    || !validBoundedText(value.requestedAiModel)) {
    return null;
  }
  // Absent (direct, and every record older than the gateway) or the exact literal.
  if (value.aiTransport !== undefined && value.aiTransport !== 'cloudflare-gateway') return null;
  if (!isProviderType(value.aiProvider)) return null;
  // Only OpenRouter routes a request to another provider, and it always names it.
  if (value.aiProvider === 'openrouter'
    ? !validBoundedText(value.routedProvider)
    : value.routedProvider !== undefined) return null;
  return {
    aiProvider: value.aiProvider,
    aiModel: value.aiModel,
    requestedAiModel: value.requestedAiModel,
    ...(typeof value.routedProvider === 'string' ? { routedProvider: value.routedProvider } : {}),
    ...(value.aiTransport === 'cloudflare-gateway' ? { aiTransport: 'cloudflare-gateway' as const } : {}),
  };
}

/** The provenance a provider execution reports, or null when it is not valid. */
export function executionProvenance(execution: ProviderExecution): SynthesisProvenance | null {
  return validateProvenance({
    aiProvider: execution.provider,
    aiModel: execution.model,
    requestedAiModel: execution.requestedModel,
    routedProvider: execution.routedProvider,
    aiTransport: execution.aiTransport,
  });
}
