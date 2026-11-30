import { NextResponse } from 'next/server';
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

/**
 * The refusal for a configuration whose provider is unknown (400) or has no
 * key (409 PROVIDER_NOT_CONFIGURED), else null. `action` completes "before …".
 */
export function providerCredentialRefusal(
  context: Parameters<typeof missingProviderCredential>[0],
  config: StudyConfig,
  action: string,
): NextResponse | null {
  let missingProvider;
  try {
    missingProvider = missingProviderCredential(context, config);
  } catch {
    return NextResponse.json({ error: 'The selected AI provider is invalid.' }, { status: 400 });
  }
  if (!missingProvider) return null;
  return NextResponse.json({
    error: `Connect a key for the selected AI provider before ${action}.`,
    code: 'PROVIDER_NOT_CONFIGURED',
    provider: missingProvider,
  }, { status: 409 });
}
