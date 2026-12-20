import type { AIProviderType, StudyConfig } from '@/types';

/**
 * Official API thinking levels across Google Gemini (`ThinkingLevel_2`),
 * Anthropic Claude (`OutputConfig.effort`), OpenAI Responses (`ReasoningEffort`),
 * and OpenRouter (`ReasoningEffort`), ordered from lowest to highest effort.
 */
export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value);
}

export const REASONING_EFFORT_LABELS: Readonly<Record<ReasoningEffort, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

export const INTERVIEW_DEFAULT_EFFORT: ReasoningEffort = 'low';
export const ANALYSIS_EFFORT: ReasoningEffort = 'medium';

/**
 * Baseline thinking levels supported by each provider's installed SDK when live
 * `/models` metadata is unavailable or offline.
 */
export const SDK_PROVIDER_EFFORTS: Readonly<Record<AIProviderType, readonly ReasoningEffort[]>> = {
  gemini: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  claude: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  openrouter: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
};

export interface CatalogModelItem {
  id: string;
  label: string;
  desc?: string;
  /** Official thinking levels supported by this model, ordered ascending by `REASONING_EFFORTS`. */
  supportedEfforts: readonly ReasoningEffort[];
  /** Provider-reported default effort when present (e.g. OpenRouter `reasoning.default_effort`). */
  defaultEffort?: ReasoningEffort;
  /** True when returned by the provider's live `/models` endpoint. */
  live?: boolean;
}

export interface ProviderCatalogEntry {
  provider: AIProviderType;
  label: string;
  /** True when this provider has an API key configured on the installation. */
  configured: boolean;
  /** True when `models` reflects a live `/models` response rather than static SDK defaults. */
  live: boolean;
  models: readonly CatalogModelItem[];
}

export interface ProviderCatalog {
  providers: Record<AIProviderType, ProviderCatalogEntry>;
}

/** Deduplicates and sorts effort values in canonical ascending `REASONING_EFFORTS` order. */
export function orderReasoningEfforts(efforts: Iterable<ReasoningEffort>): readonly ReasoningEffort[] {
  const present = new Set(efforts);
  return REASONING_EFFORTS.filter((level) => present.has(level));
}

export function buildEffortOptions(
  supported: readonly ReasoningEffort[],
): readonly { value: ReasoningEffort; label: string }[] {
  const levels = supported.length > 0 ? orderReasoningEfforts(supported) : REASONING_EFFORTS;
  return levels.map((value) => ({ value, label: REASONING_EFFORT_LABELS[value] }));
}

export function resolveSupportedEfforts(
  catalog: ProviderCatalog | null | undefined,
  provider: AIProviderType,
  model: string,
): readonly ReasoningEffort[] {
  const found = catalog?.providers?.[provider]?.models.find((entry) => entry.id === model);
  if (found && found.supportedEfforts.length > 0) {
    return orderReasoningEfforts(found.supportedEfforts);
  }
  return SDK_PROVIDER_EFFORTS[provider];
}

export function resolveModelDefaultEffort(
  catalog: ProviderCatalog | null | undefined,
  provider: AIProviderType,
  model: string,
): ReasoningEffort | undefined {
  return catalog?.providers?.[provider]?.models.find((entry) => entry.id === model)?.defaultEffort;
}

/**
 * Picks a valid thinking effort when a model or its supported set changes:
 * `current` if supported -> `providerDefault` if supported -> `defaultForJob`
 * if supported -> nearest lower supported level -> first supported level.
 */
export function coerceEffortForModel(
  current: ReasoningEffort | undefined,
  supported: readonly ReasoningEffort[],
  defaultForJob: ReasoningEffort,
  providerDefault?: ReasoningEffort,
): ReasoningEffort {
  const ordered = orderReasoningEfforts(supported);
  if (ordered.length === 0) return current ?? providerDefault ?? defaultForJob;
  if (current !== undefined && ordered.includes(current)) return current;
  if (providerDefault !== undefined && ordered.includes(providerDefault)) return providerDefault;
  if (ordered.includes(defaultForJob)) return defaultForJob;

  const targetRank = REASONING_EFFORTS.indexOf(current ?? defaultForJob);
  let nearestLower: ReasoningEffort | undefined;
  for (const level of ordered) {
    if (REASONING_EFFORTS.indexOf(level) <= targetRank) {
      nearestLower = level;
    }
  }
  return nearestLower ?? ordered[0];
}

export function conversationEffort(study: Pick<StudyConfig, 'enableReasoning'>): ReasoningEffort {
  return study.enableReasoning === true ? 'medium' : 'low';
}
