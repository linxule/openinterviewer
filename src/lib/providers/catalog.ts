import type { AIProviderType } from '@/types';
import { utf8Bytes } from '@/lib/byteSize';
import { sha256Hex } from '@/lib/digest';
import {
  isWellFormedModelId,
  PROVIDER_KEY_NAMES,
  PROVIDER_MODELS,
  PROVIDER_OPTIONS,
  PROVIDER_TYPES,
  validBoundedText,
} from '@/lib/providerRegistry';
import { readStreamBytes } from '@/lib/requestBody';
import { logRequestEvent } from '@/lib/requestLog';
import {
  isReasoningEffort,
  orderReasoningEfforts,
  SDK_PROVIDER_EFFORTS,
  type CatalogModelItem,
  type ProviderCatalog,
  type ProviderCatalogEntry,
  type ReasoningEffort,
} from './effort';
import {
  providerEndpoint,
  resolveProviderRoute,
  withExactGatewayHeaders,
  type ProviderRoute,
} from './endpoint';

export const CATALOG_FETCH_TIMEOUT_MS = 4_000;
export const CATALOG_CACHE_TTL_MS = 15 * 60 * 1_000;
export const CATALOG_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_LIVE_EXTRA_MODELS = 250;

const CLAUDE_EFFORT_KEYS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Obvious non-text audio/image/embedding/moderation model prefixes skipped in live listings. */
const NON_TEXT_OPENAI_MODEL =
  /^(?:whisper|tts-|dall-e|gpt-image|chatgpt-image|sora|text-embedding|embedding|omni-moderation|text-moderation|babbage|davinci|ada|curie)(?:$|-)/i;
const NON_TEXT_OPENAI_SUFFIX = /-(?:transcribe|tts|audio|audio-preview|realtime|realtime-preview|embedding|moderation)(?:$|-)/i;
const NON_TEXT_GEMINI_MODEL = /^(?:text-embedding|embedding|gemini-embedding|aqa|imagen|veo|chirp)(?:$|-)/i;
const NON_TEXT_GEMINI_SUFFIX = /-(?:tts|transcribe|embedding|image-generation)(?:$|-)/i;

type DiscoveredModel = {
  id: string;
  label?: string;
  desc?: string;
  supportedEfforts: readonly ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
};

type CacheRecord = {
  expiresAt: number;
  entry: ProviderCatalogEntry;
};

const catalogCache = new Map<string, CacheRecord>();
const inflightCatalog = new Map<string, Promise<ProviderCatalogEntry>>();

export function clearProviderCatalogServerCache(): void {
  catalogCache.clear();
  inflightCatalog.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function providerLabel(provider: AIProviderType): string {
  return PROVIDER_OPTIONS.find((entry) => entry.id === provider)?.label ?? provider;
}

function providerKey(env: Readonly<Record<string, unknown>>, provider: AIProviderType): string | null {
  const raw = env[PROVIDER_KEY_NAMES[provider]];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

function baselineProviderEntry(provider: AIProviderType, configured: boolean): ProviderCatalogEntry {
  return {
    provider,
    label: providerLabel(provider),
    configured,
    live: false,
    models: PROVIDER_MODELS[provider].map((item) => ({
      id: item.id,
      label: item.label,
      desc: item.desc,
      supportedEfforts: SDK_PROVIDER_EFFORTS[provider],
      live: false,
    })),
  };
}

function mergeWithCuratedModels(
  provider: AIProviderType,
  discovered: readonly DiscoveredModel[],
): ProviderCatalogEntry {
  const byId = new Map<string, DiscoveredModel>();
  for (const item of discovered) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }

  const curatedIds = new Set<string>();
  const merged: CatalogModelItem[] = [];

  for (const curated of PROVIDER_MODELS[provider]) {
    curatedIds.add(curated.id);
    const live = byId.get(curated.id);
    merged.push({
      id: curated.id,
      label: curated.label,
      desc: curated.desc,
      supportedEfforts: live ? live.supportedEfforts : SDK_PROVIDER_EFFORTS[provider],
      ...(live?.defaultEffort ? { defaultEffort: live.defaultEffort } : {}),
      live: Boolean(live),
    });
  }

  let extras = 0;
  for (const live of byId.values()) {
    if (curatedIds.has(live.id)) continue;
    if (extras >= MAX_LIVE_EXTRA_MODELS) break;
    extras += 1;
    merged.push({
      id: live.id,
      label: live.label && validBoundedText(live.label) ? live.label.trim() : live.id,
      ...(live.desc && live.desc.trim() !== '' ? { desc: live.desc.trim().slice(0, 240) } : {}),
      supportedEfforts: live.supportedEfforts,
      ...(live.defaultEffort ? { defaultEffort: live.defaultEffort } : {}),
      live: true,
    });
  }

  return {
    provider,
    label: providerLabel(provider),
    configured: true,
    live: true,
    models: merged,
  };
}

export function parseAnthropicModelsPayload(payload: unknown): DiscoveredModel[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
  const out: DiscoveredModel[] = [];
  for (const raw of payload.data) {
    if (!isRecord(raw) || !isWellFormedModelId('claude', raw.id)) continue;
    if (raw.lifecycle === 'retired') continue;

    let supportedEfforts: readonly ReasoningEffort[] = SDK_PROVIDER_EFFORTS.claude;
    if (isRecord(raw.capabilities)) {
      const caps = raw.capabilities;
      const thinking = isRecord(caps.thinking) ? caps.thinking : null;
      const thinkingTypes = thinking && isRecord(thinking.types) ? thinking.types : null;
      const disabledSupport = thinkingTypes && isRecord(thinkingTypes.disabled) ? thinkingTypes.disabled : null;
      const adaptiveSupport = thinkingTypes && isRecord(thinkingTypes.adaptive) ? thinkingTypes.adaptive : null;
      const allowsNone = disabledSupport?.supported !== false;
      const adaptiveDisallowed = thinking?.supported === false || adaptiveSupport?.supported === false;

      if (adaptiveDisallowed) {
        supportedEfforts = ['none'];
      } else {
        const effortCap = isRecord(caps.effort) ? caps.effort : null;
        if (effortCap) {
          const levels: ReasoningEffort[] = [];
          if (allowsNone) levels.push('none');
          if (effortCap.supported !== false) {
            for (const key of CLAUDE_EFFORT_KEYS) {
              const support = effortCap[key];
              if (isRecord(support) && support.supported === true) {
                levels.push(key);
              }
            }
          }
          if (levels.length > 0) {
            supportedEfforts = orderReasoningEfforts(levels);
          }
        }
      }
    }

    out.push({
      id: raw.id.trim(),
      ...(typeof raw.display_name === 'string' && raw.display_name.trim() !== ''
        ? { label: raw.display_name.trim() }
        : {}),
      supportedEfforts,
    });
  }
  return out.length > 0 ? out : null;
}

export function parseOpenRouterModelsPayload(payload: unknown): DiscoveredModel[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
  const out: DiscoveredModel[] = [];
  for (const raw of payload.data) {
    if (!isRecord(raw) || !isWellFormedModelId('openrouter', raw.id)) continue;

    const reasoning = isRecord(raw.reasoning) ? raw.reasoning : null;
    const rawParams = Array.isArray(raw.supported_parameters)
      ? raw.supported_parameters
      : Array.isArray(raw.supportedParameters)
        ? raw.supportedParameters
        : null;

    let supportedEfforts: readonly ReasoningEffort[] = SDK_PROVIDER_EFFORTS.openrouter;
    let defaultEffort: ReasoningEffort | undefined;

    if (reasoning) {
      const mandatory = reasoning.mandatory === true;
      const defaultEnabled = reasoning.default_enabled === true || reasoning.defaultEnabled === true;
      const rawDefault = reasoning.default_effort ?? reasoning.defaultEffort;
      if (isReasoningEffort(rawDefault) && (!mandatory || rawDefault !== 'none')) {
        defaultEffort = rawDefault;
      }

      const rawSupported = reasoning.supported_efforts ?? reasoning.supportedEfforts;
      if (Array.isArray(rawSupported)) {
        const levels: ReasoningEffort[] = rawSupported.filter(isReasoningEffort);
        if (!mandatory && !defaultEnabled && !levels.includes('none')) {
          levels.push('none');
        }
        const filtered = mandatory ? levels.filter((lvl) => lvl !== 'none') : levels;
        supportedEfforts = filtered.length > 0
          ? orderReasoningEfforts(filtered)
          : orderReasoningEfforts(
              SDK_PROVIDER_EFFORTS.openrouter.filter(
                (lvl) => (!mandatory && !defaultEnabled) || lvl !== 'none',
              ),
            );
      } else {
        const all = mandatory || defaultEnabled
          ? SDK_PROVIDER_EFFORTS.openrouter.filter((lvl) => lvl !== 'none')
          : SDK_PROVIDER_EFFORTS.openrouter;
        supportedEfforts = orderReasoningEfforts(all);
      }
    } else if (rawParams) {
      const supportsReasoning = rawParams.some(
        (param) => param === 'reasoning' || param === 'reasoning_effort' || param === 'include_reasoning',
      );
      if (!supportsReasoning) {
        supportedEfforts = ['none'];
        defaultEffort = 'none';
      }
    }

    out.push({
      id: raw.id.trim(),
      ...(typeof raw.name === 'string' && raw.name.trim() !== '' ? { label: raw.name.trim() } : {}),
      supportedEfforts,
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }
  return out.length > 0 ? out : null;
}

export function parseGeminiModelsPayload(payload: unknown): DiscoveredModel[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.models)) return null;
  const out: DiscoveredModel[] = [];
  for (const raw of payload.models) {
    if (!isRecord(raw) || typeof raw.name !== 'string') continue;
    const id = raw.name.trim().replace(/^models\//, '');
    if (!isWellFormedModelId('gemini', id)) continue;
    if (NON_TEXT_GEMINI_MODEL.test(id) || NON_TEXT_GEMINI_SUFFIX.test(id)) continue;

    const methods = Array.isArray(raw.supportedGenerationMethods)
      ? raw.supportedGenerationMethods
      : Array.isArray(raw.supportedActions)
        ? raw.supportedActions
        : null;
    if (
      methods
      && methods.length > 0
      && !methods.some((m) => m === 'generateContent' || m === 'createInteraction' || m === 'bidiGenerateContent')
    ) {
      continue;
    }

    const supportedEfforts: readonly ReasoningEffort[] =
      raw.thinking === false ? ['none'] : SDK_PROVIDER_EFFORTS.gemini;

    out.push({
      id,
      ...(typeof raw.displayName === 'string' && raw.displayName.trim() !== ''
        ? { label: raw.displayName.trim() }
        : {}),
      supportedEfforts,
    });
  }
  return out.length > 0 ? out : null;
}

export function parseOpenAIModelsPayload(payload: unknown): DiscoveredModel[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) return null;
  const out: DiscoveredModel[] = [];
  for (const raw of payload.data) {
    if (!isRecord(raw) || !isWellFormedModelId('openai', raw.id)) continue;
    const id = raw.id.trim();
    if (NON_TEXT_OPENAI_MODEL.test(id) || NON_TEXT_OPENAI_SUFFIX.test(id)) continue;
    out.push({
      id,
      supportedEfforts: SDK_PROVIDER_EFFORTS.openai,
    });
  }
  return out.length > 0 ? out : null;
}

function buildProviderCatalogRequest(
  provider: AIProviderType,
  route: ProviderRoute,
  key: string,
): { url: string; headers: Headers; parse: (payload: unknown) => DiscoveredModel[] | null } {
  const endpoint = providerEndpoint(provider, route);
  switch (provider) {
    case 'claude':
      return {
        url: `${endpoint.baseURL}/v1/models?limit=100`,
        headers: withExactGatewayHeaders(
          new Headers({
            Accept: 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          }),
          endpoint.headers,
        ),
        parse: parseAnthropicModelsPayload,
      };
    case 'openrouter':
      return {
        url: `${endpoint.baseURL}/models`,
        headers: withExactGatewayHeaders(
          new Headers({
            Accept: 'application/json',
            Authorization: `Bearer ${key}`,
          }),
          endpoint.headers,
        ),
        parse: parseOpenRouterModelsPayload,
      };
    case 'gemini':
      return {
        url: `${endpoint.baseURL}/v1beta/models?pageSize=100&key=${encodeURIComponent(key)}`,
        headers: withExactGatewayHeaders(
          new Headers({ Accept: 'application/json' }),
          endpoint.headers,
        ),
        parse: parseGeminiModelsPayload,
      };
    case 'openai':
      return {
        url: `${endpoint.baseURL}/models`,
        headers: withExactGatewayHeaders(
          new Headers({
            Accept: 'application/json',
            Authorization: `Bearer ${key}`,
          }),
          endpoint.headers,
        ),
        parse: parseOpenAIModelsPayload,
      };
  }
}

async function fetchOneProviderCatalog(
  provider: AIProviderType,
  route: ProviderRoute,
  key: string,
  options: { fetchImpl: typeof fetch; now: number; routePath?: string; timeoutMs: number },
): Promise<ProviderCatalogEntry> {
  const [tokenPrefix, keyPrefix] = await Promise.all([
    sha256Hex(route.token).then((digest) => digest.slice(0, 16)),
    sha256Hex(key).then((digest) => digest.slice(0, 16)),
  ]);
  const cacheKey = `${provider}:${route.accountId}:${route.gatewayId}:${tokenPrefix}:${keyPrefix}`;
  const cached = catalogCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > options.now) {
      return cached.entry;
    }
    catalogCache.delete(cacheKey);
  }

  const existing = inflightCatalog.get(cacheKey);
  if (existing) {
    return existing;
  }

  const pending = (async (): Promise<ProviderCatalogEntry> => {
    const req = buildProviderCatalogRequest(provider, route, key);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await options.fetchImpl(req.url, {
        method: 'GET',
        headers: req.headers,
        signal: controller.signal,
      });
      if (!response.ok) {
        logRequestEvent({
          event: 'provider.failure',
          ...(options.routePath ? { route: options.routePath } : {}),
          provider,
          operation: 'models-catalog',
          status: response.status,
          reason: 'provider-failure',
        });
        return baselineProviderEntry(provider, true);
      }
      const declaredLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > CATALOG_MAX_RESPONSE_BYTES) {
        response.body?.cancel().catch(() => undefined);
        logRequestEvent({
          event: 'provider.failure',
          ...(options.routePath ? { route: options.routePath } : {}),
          provider,
          operation: 'models-catalog',
          reason: 'too-large',
        });
        return baselineProviderEntry(provider, true);
      }
      const bytes = await readStreamBytes(response.body, CATALOG_MAX_RESPONSE_BYTES);
      if (bytes === null) {
        logRequestEvent({
          event: 'provider.failure',
          ...(options.routePath ? { route: options.routePath } : {}),
          provider,
          operation: 'models-catalog',
          reason: 'too-large',
        });
        return baselineProviderEntry(provider, true);
      }
      const text = new TextDecoder().decode(bytes);
      if (utf8Bytes(text) > CATALOG_MAX_RESPONSE_BYTES) {
        logRequestEvent({
          event: 'provider.failure',
          ...(options.routePath ? { route: options.routePath } : {}),
          provider,
          operation: 'models-catalog',
          reason: 'too-large',
        });
        return baselineProviderEntry(provider, true);
      }
      const payload: unknown = JSON.parse(text);
      const discovered = req.parse(payload);
      if (discovered === null) {
        logRequestEvent({
          event: 'provider.failure',
          ...(options.routePath ? { route: options.routePath } : {}),
          provider,
          operation: 'models-catalog',
          reason: 'invalid',
        });
        return baselineProviderEntry(provider, true);
      }
      const entry = mergeWithCuratedModels(provider, discovered);
      for (const [k, record] of catalogCache) {
        if (record.expiresAt <= options.now) {
          catalogCache.delete(k);
        }
      }
      catalogCache.set(cacheKey, {
        expiresAt: options.now + CATALOG_CACHE_TTL_MS,
        entry,
      });
      return entry;
    } catch {
      logRequestEvent({
        event: 'provider.failure',
        ...(options.routePath ? { route: options.routePath } : {}),
        provider,
        operation: 'models-catalog',
        reason: controller.signal.aborted ? 'timeout' : 'provider-failure',
      });
      return baselineProviderEntry(provider, true);
    } finally {
      clearTimeout(timer);
    }
  })();

  inflightCatalog.set(cacheKey, pending);
  try {
    return await pending;
  } finally {
    if (inflightCatalog.get(cacheKey) === pending) {
      inflightCatalog.delete(cacheKey);
    }
  }
}

export async function discoverProviderCatalog(
  env: Readonly<Record<string, unknown>>,
  options?: {
    fetchImpl?: typeof fetch;
    now?: number;
    route?: string;
    timeoutMs?: number;
  },
): Promise<ProviderCatalog> {
  const routeResolution = resolveProviderRoute(env);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = options?.now ?? Date.now();
  const timeoutMs = options?.timeoutMs ?? CATALOG_FETCH_TIMEOUT_MS;

  const entries = await Promise.all(
    PROVIDER_TYPES.map(async (provider): Promise<[AIProviderType, ProviderCatalogEntry]> => {
      const key = providerKey(env, provider);
      if (!key || !routeResolution.ok) {
        return [provider, baselineProviderEntry(provider, Boolean(key))];
      }
      const entry = await fetchOneProviderCatalog(provider, routeResolution.route, key, {
        fetchImpl,
        now,
        routePath: options?.route,
        timeoutMs,
      });
      return [provider, entry];
    }),
  );

  return {
    providers: Object.fromEntries(entries) as Record<AIProviderType, ProviderCatalogEntry>,
  };
}
