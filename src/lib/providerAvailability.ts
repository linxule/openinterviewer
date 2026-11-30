import type { AIProviderType, StudyConfig } from '@/types';
import type { ResearcherContext } from './researcherContext';
import { resolveProviderType } from './providers';

/**
 * The study's provider when the installation holds no key for it, else null.
 * Both transports send the provider's own key, so availability is key presence.
 */
export function missingProviderCredential(
  context: Pick<
    ResearcherContext,
    'geminiApiKey' | 'anthropicApiKey' | 'openaiApiKey' | 'openrouterApiKey'
  >,
  config: StudyConfig,
): AIProviderType | null {
  const provider = resolveProviderType(config);
  const credential = {
    gemini: context.geminiApiKey,
    claude: context.anthropicApiKey,
    openai: context.openaiApiKey,
    openrouter: context.openrouterApiKey,
  } satisfies Record<AIProviderType, string | null>;
  return credential[provider]?.trim() ? null : provider;
}
