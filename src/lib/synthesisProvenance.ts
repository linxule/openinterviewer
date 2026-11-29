import type { AggregateSynthesisResult, AIProviderType } from '@/types';
import { isKnownProviderModel, PROVIDER_MODELS } from './providerRegistry';
import { gatewayRouteForProvider, isGatewayProvider, toGatewayModelId, type GatewayProviderType } from './aiTransport';

/**
 * Shared validation for server-generated interview, aggregate, and follow-up
 * provenance. Stored results must name a known requested provider/model and
 * the model that actually produced the output, including its route when used.
 */
export interface SynthesisProvenance {
  aiProvider: AIProviderType;
  aiModel: string;
  requestedAiModel: string;
  routedProvider?: string;
  /**
   * Present only when the request went through Cloudflare AI Gateway (RT-11).
   * It names the transport, not a provider: the model is still the one the
   * provider reported and `routedProvider` keeps its meaning.
   */
  aiTransport?: 'cloudflare-gateway';
}

export function validBoundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
}

type ProvenanceFields = {
  aiProvider: AIProviderType;
  aiModel: unknown;
  requestedAiModel?: unknown;
  routedProvider?: unknown;
  aiTransport?: unknown;
};

// These native choices were selectable through 5.4.5. They can identify a
// stored result, but must never make a model eligible for a new provider call.
const HISTORICAL_NATIVE_MODELS: Record<GatewayProviderType, readonly string[]> = {
  gemini: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.1-pro-preview', 'gemini-3.7-flash'],
  claude: ['claude-sonnet-4-5', 'claude-opus-4-5'],
  openai: ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol'],
};

export function validateProvenance(value: ProvenanceFields): SynthesisProvenance | null {
  return readProvenance(value, 'current');
}

function readProvenance(
  value: ProvenanceFields,
  scope: 'current' | 'stored',
): SynthesisProvenance | null {
  if (!validBoundedText(value.aiModel)
    || !validBoundedText(value.requestedAiModel)) {
    return null;
  }
  // Absent (direct, Vercel AI Gateway, every older record) or the exact literal.
  if (value.aiTransport !== undefined && value.aiTransport !== 'cloudflare-gateway') return null;
  if (value.aiProvider === 'openrouter') {
    if (!isKnownProviderModel(value.aiProvider, value.requestedAiModel)
      || !validBoundedText(value.routedProvider)) return null;
  } else if (isGatewayProvider(value.aiProvider)) {
    const provider = value.aiProvider;
    const historicalModels = scope === 'stored' ? HISTORICAL_NATIVE_MODELS[provider] : [];
    if (value.routedProvider === undefined) {
      if (!isKnownProviderModel(provider, value.requestedAiModel)
        && !historicalModels.includes(value.requestedAiModel)) return null;
    } else {
      // A Vercel AI Gateway route never runs through Cloudflare AI Gateway.
      if (value.aiTransport !== undefined) return null;
      // Check the exact creator route and its generation-time model mapping,
      // not the installation's current transport or model defaults.
      const mapsToRequestedModel = (id: string) =>
        toGatewayModelId(provider, id) === value.requestedAiModel;
      if (value.routedProvider !== gatewayRouteForProvider(provider)
        || (!PROVIDER_MODELS[provider].some(model => mapsToRequestedModel(model.id))
          && !historicalModels.some(mapsToRequestedModel))) return null;
    }
  } else {
    return null;
  }
  return {
    aiProvider: value.aiProvider,
    aiModel: value.aiModel,
    requestedAiModel: value.requestedAiModel,
    ...(typeof value.routedProvider === 'string' ? { routedProvider: value.routedProvider } : {}),
    ...(value.aiTransport === 'cloudflare-gateway' ? { aiTransport: 'cloudflare-gateway' as const } : {}),
  };
}

/**
 * The aggregate provenance gate: null when the record does not name a known
 * provider and the model that actually ran.
 */
export function aggregateProvenance(
  synthesis: AggregateSynthesisResult,
  scope: 'current' | 'stored' = 'current',
): SynthesisProvenance | null {
  return readProvenance(synthesis, scope);
}
