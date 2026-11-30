import type { AIProviderType } from '@/types';
import type { ProviderExecution } from './ai';
import { isProviderType } from './providers/synthesisModel';
import { validBoundedText } from './providerRegistry';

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
   * The transport, not a provider. Every record this version writes carries
   * it; a record from before the installation used the gateway does not.
   */
  aiTransport?: 'cloudflare-gateway';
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

/** A provider execution under the stored provenance names; `execution()` bounded it. */
export function executionProvenance(execution: ProviderExecution): SynthesisProvenance {
  return {
    aiProvider: execution.provider,
    aiModel: execution.model,
    requestedAiModel: execution.requestedModel,
    ...(execution.routedProvider ? { routedProvider: execution.routedProvider } : {}),
    aiTransport: execution.aiTransport,
  };
}
