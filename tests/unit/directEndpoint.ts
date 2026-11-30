import type { ProviderEndpoint } from '@/lib/providers/endpoint';
import type { AIProviderType } from '@/types';

/** Each provider's own API. The app sends only through its gateway; tests and the paid smoke call providers directly. */
export const DIRECT_BASE_URL: Readonly<Record<AIProviderType, string>> = {
  gemini: 'https://generativelanguage.googleapis.com',
  claude: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

/**
 * A provider's own API with no extra headers, for an adapter a test constructs itself.
 * Results built on it still carry the application's `aiTransport: 'cloudflare-gateway'`.
 */
export function directEndpoint(provider: AIProviderType): ProviderEndpoint {
  return { baseURL: DIRECT_BASE_URL[provider], headers: {} };
}
