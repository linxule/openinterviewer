import type { AIProviderType } from '@/types';
import { isProviderType, PROVIDER_MODELS, PROVIDER_OPTIONS } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  coerceEffortForModel,
  isReasoningEffort,
  orderReasoningEfforts,
  REASONING_EFFORTS,
  resolveModelDefaultEffort,
  resolveSupportedEfforts,
  SDK_PROVIDER_EFFORTS,
  type CatalogModelItem,
  type ProviderCatalog,
  type ProviderCatalogEntry,
  type ReasoningEffort,
} from './effort';

export {
  buildEffortOptions,
  coerceEffortForModel,
  resolveModelDefaultEffort,
  resolveSupportedEfforts,
  type CatalogModelItem,
  type ProviderCatalog,
  type ProviderCatalogEntry,
};

export interface CatalogModelOptionItem {
  id: string;
  label: string;
  desc?: string;
}

export interface CatalogProviderGroup {
  provider: AIProviderType;
  label: string;
  models: readonly CatalogModelOptionItem[];
}

/** Static baseline catalog when offline, signed out, or before `/api/providers/models` resolves. */
export function fallbackProviderCatalog(): ProviderCatalog {
  const entries = PROVIDER_OPTIONS.map(({ id, label }): [AIProviderType, ProviderCatalogEntry] => [
    id,
    {
      provider: id,
      label,
      configured: false,
      live: false,
      models: PROVIDER_MODELS[id].map((model) => ({
        id: model.id,
        label: model.label,
        desc: model.desc,
        supportedEfforts: SDK_PROVIDER_EFFORTS[id],
        live: false,
      })),
    },
  ]);
  return { providers: Object.fromEntries(entries) as Record<AIProviderType, ProviderCatalogEntry> };
}

/**
 * Builds `<ModelEffortField>` provider groups in 1 line, merging live `/models`
 * discoveries when available and falling back to curated `PROVIDER_MODELS`.
 */
export function buildModelGroupsWithCatalog(
  catalog?: ProviderCatalog | null,
): readonly CatalogProviderGroup[] {
  return PROVIDER_OPTIONS.map(({ id, label }) => {
    const entry = catalog?.providers?.[id];
    const sourceModels = entry && entry.models.length > 0 ? entry.models : PROVIDER_MODELS[id];
    return {
      provider: id,
      label: entry?.label || label,
      models: sourceModels.map((model) => ({
        id: model.id,
        label: model.label,
        ...(model.desc ? { desc: model.desc } : {}),
      })),
    };
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCatalogPayload(raw: unknown): ProviderCatalog | null {
  if (!isPlainRecord(raw) || !isPlainRecord(raw.providers)) return null;
  const fallback = fallbackProviderCatalog();
  const providers = { ...fallback.providers };
  for (const { id, label } of PROVIDER_OPTIONS) {
    const entry = raw.providers[id];
    if (!isPlainRecord(entry) || !isProviderType(entry.provider) || !Array.isArray(entry.models)) continue;
    const models: CatalogModelItem[] = [];
    for (const item of entry.models) {
      if (!isPlainRecord(item) || typeof item.id !== 'string' || item.id.trim() === '') continue;
      const itemLabel = typeof item.label === 'string' && item.label.trim() !== '' ? item.label : item.id;
      const desc = typeof item.desc === 'string' && item.desc.trim() !== '' ? item.desc : undefined;
      const rawEfforts = Array.isArray(item.supportedEfforts)
        ? item.supportedEfforts.filter(isReasoningEffort)
        : [];
      const supportedEfforts =
        rawEfforts.length > 0 ? orderReasoningEfforts(rawEfforts) : SDK_PROVIDER_EFFORTS[id];
      const defaultEffort = isReasoningEffort(item.defaultEffort) ? item.defaultEffort : undefined;
      models.push({
        id: item.id,
        label: itemLabel,
        ...(desc ? { desc } : {}),
        supportedEfforts,
        ...(defaultEffort ? { defaultEffort } : {}),
        ...(typeof item.live === 'boolean' ? { live: item.live } : {}),
      });
    }
    if (models.length > 0) {
      providers[id] = {
        provider: id,
        label: typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label : label,
        configured: entry.configured === true,
        live: entry.live === true,
        models,
      };
    }
  }
  return { providers };
}

const CLIENT_CACHE_TTL_MS = 15 * 60 * 1_000;

let cachedCatalog: { expiresAt: number; value: ProviderCatalog } | null = null;
let inflightCatalog: Promise<ProviderCatalog | null> | null = null;

export function resetProviderCatalogCache(): void {
  cachedCatalog = null;
  inflightCatalog = null;
}

/**
 * Fetches `/api/providers/models` with an in-tab cache so switching between
 * protocol and analysis tabs does not re-fetch. Returns `null` on offline,
 * signed-out, or transient failures so callers fall back to `SDK_PROVIDER_EFFORTS`.
 */
export async function fetchProviderCatalog(fetchImpl?: typeof fetch): Promise<ProviderCatalog | null> {
  const useSharedCache = fetchImpl === undefined;
  const now = Date.now();
  if (useSharedCache) {
    if (cachedCatalog && cachedCatalog.expiresAt > now) return cachedCatalog.value;
    if (inflightCatalog) return inflightCatalog;
  }

  const run = async (): Promise<ProviderCatalog | null> => {
    const fn = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
    if (!fn) return null;
    try {
      const response = await fn('/api/providers/models', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!response.ok) return null;
      const parsed = parseCatalogPayload(await response.json());
      if (parsed && useSharedCache) {
        cachedCatalog = { expiresAt: Date.now() + CLIENT_CACHE_TTL_MS, value: parsed };
      }
      return parsed;
    } catch {
      return null;
    } finally {
      if (useSharedCache) inflightCatalog = null;
    }
  };

  const promise = run();
  if (useSharedCache) inflightCatalog = promise;
  return promise;
}

export { REASONING_EFFORTS, type ReasoningEffort };
