import {
  AIProviderType,
  CLAUDE_MODELS,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  GEMINI_MODELS,
  OPENAI_MODELS,
  OPENROUTER_MODELS,
} from '@/types';

/** Each provider's native secret name in the Worker env. */
export const PROVIDER_KEY_NAMES = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
} as const satisfies Record<AIProviderType, string>;

export type ProviderType = AIProviderType;

export const PROVIDER_TYPES: readonly ProviderType[] = [
  'gemini',
  'claude',
  'openai',
  'openrouter',
];

export function isProviderType(value: unknown): value is ProviderType {
  return typeof value === 'string' && (PROVIDER_TYPES as readonly string[]).includes(value);
}

export const PROVIDER_OPTIONS: ReadonlyArray<{
  id: AIProviderType;
  label: string;
  desc: string;
}> = [
  { id: 'gemini', label: 'Google Gemini', desc: 'Google GenAI Interactions API' },
  { id: 'claude', label: 'Anthropic Claude', desc: 'Anthropic Messages API' },
  { id: 'openai', label: 'OpenAI', desc: 'OpenAI Responses API' },
  { id: 'openrouter', label: 'OpenRouter', desc: 'Privacy-constrained multi-provider routing' },
];

export const PROVIDER_MODELS = {
  gemini: GEMINI_MODELS,
  claude: CLAUDE_MODELS,
  openai: OPENAI_MODELS,
  openrouter: OPENROUTER_MODELS,
} satisfies Record<AIProviderType, typeof GEMINI_MODELS>;

export const DEFAULT_MODEL_BY_PROVIDER = {
  gemini: DEFAULT_GEMINI_MODEL,
  claude: DEFAULT_CLAUDE_MODEL,
  openai: DEFAULT_OPENAI_MODEL,
  openrouter: DEFAULT_OPENROUTER_MODEL,
} satisfies Record<AIProviderType, string>;

const MAX_MODEL_ID_LENGTH = 200;

/** A model id, or a provider name a route reports: present and at most 200 characters. */
export function validBoundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_MODEL_ID_LENGTH;
}

const OPENROUTER_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._:-]{0,134}$/i;

export function isOpenRouterModelId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_MODEL_ID_LENGTH
    && value !== 'openrouter/auto'
    && OPENROUTER_MODEL_ID.test(value);
}

/**
 * Whether `model` is shaped like a model id for `provider`. Not a membership
 * test: the lists above are what the study form offers, and whether a model
 * exists is the provider's answer at request time.
 */
export function isWellFormedModelId(provider: AIProviderType, model: unknown): model is string {
  return provider === 'openrouter' ? isOpenRouterModelId(model) : validBoundedText(model);
}

/** Whether the study form offers `model` for `provider`. */
export function isListedModel(provider: AIProviderType, model: string | undefined): boolean {
  return PROVIDER_MODELS[provider].some((option) => option.id === model);
}
