import { providerEndpoint, type ProviderEndpoint } from '@/lib/providers/endpoint';
import type { AIProviderType } from '@/types';

/** The direct route's endpoint, for an adapter a test constructs itself. */
export function directEndpoint(provider: AIProviderType): ProviderEndpoint {
  return providerEndpoint(provider, { transport: 'direct' });
}
