// Provider-availability status shared by StudySetup's container and
// ProviderSection.

import { AIProviderType } from '@/types';
import type { AITransport } from '@/lib/aiTransport';
import type { InterviewLanguage } from '@/lib/i18n/languages';

export type ConfigStatus = {
  aiTransport: AITransport;
  hasAnthropicKey: boolean;
  hasGeminiKey: boolean;
  hasOpenAiKey: boolean;
  hasOpenRouterKey: boolean;
  /** Workers AI speech-to-text is configured (voice input 'installation'). */
  hasVoiceTranscription?: boolean;
  /** The installation's analysis language (ANALYSIS_LANGUAGE); English when unset. */
  analysisLanguage?: InterviewLanguage;
  /** ANALYSIS_LANGUAGE is set to something other than the six codes; analysis stays in English. */
  analysisLanguageInvalid?: boolean;
};

export const PROVIDER_STATUS_FIELD = {
  gemini: 'hasGeminiKey',
  claude: 'hasAnthropicKey',
  openai: 'hasOpenAiKey',
  openrouter: 'hasOpenRouterKey',
} as const satisfies Record<AIProviderType, keyof Omit<ConfigStatus, 'aiTransport' | 'analysisLanguage' | 'analysisLanguageInvalid'>>;

export const isProviderConfigured = (
  provider: AIProviderType,
  status: ConfigStatus | null
) => Boolean(status?.[PROVIDER_STATUS_FIELD[provider]]);
