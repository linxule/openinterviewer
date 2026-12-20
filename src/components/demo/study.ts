import type { AIProviderType } from '@/types';
import { LANGUAGE_NATIVE_NAMES, LANGUAGE_TAGS } from '@/lib/i18n/languages';
import type { ConsentPageView } from '@/lib/protocol/consentPage';
import type { Ground } from '@/lib/protocol/ground';
import type { ReasoningEffort } from '@/lib/providers/effort';

export const LANGUAGES = ['en', 'es', 'zh'] as const;
export type DemoLanguage = (typeof LANGUAGES)[number];

export const LANGUAGE_CHOICES = LANGUAGES.map((language) => ({
  value: language,
  label: LANGUAGE_NATIVE_NAMES[language],
  lang: LANGUAGE_TAGS[language],
}));

export const CONSENT_LABELS = { en: 'Consent to take part', es: 'Consentimiento', zh: '参与同意' };
export const THANK_YOU_HEADINGS = { en: 'Thank you', es: 'Gracias', zh: '谢谢' };

interface ConsentWords {
  clauses: readonly string[];
  acceptLabel: string;
}

export interface DemoModelSetting {
  provider: AIProviderType;
  name: string;
  reasoning: ReasoningEffort;
}

export interface DemoProtocol {
  name: string;
  ground: Ground;
  researchQuestion: string;
  languages: readonly DemoLanguage[];
  consent: Record<DemoLanguage, ConsentWords>;
  topicGuide: readonly string[];
  instructions: string;
  thankYou: Record<DemoLanguage, string>;
  readingFocus: string;
  codebook: readonly string[];
  models: {
    interview: DemoModelSetting;
    reading: DemoModelSetting;
    crossCase: DemoModelSetting;
    explore: DemoModelSetting;
  };
  voice: 'Off';
}

/** The consent page in a language, in the shape the product's consent page draws. */
export function consentView(protocol: DemoProtocol, language: DemoLanguage): ConsentPageView {
  const { clauses, acceptLabel } = protocol.consent[language];
  return { language, label: CONSENT_LABELS[language], name: protocol.name, blocks: [...clauses], acceptLabel };
}

const PROVIDER: AIProviderType = 'gemini';
const MODEL = 'gemini-4-hydrogen';

/** Both scripted studies name the same model; nothing calls it. */
export const DEMO_MODELS: DemoProtocol['models'] = {
  interview: { provider: PROVIDER, name: MODEL, reasoning: 'low' },
  reading: { provider: PROVIDER, name: MODEL, reasoning: 'medium' },
  crossCase: { provider: PROVIDER, name: MODEL, reasoning: 'medium' },
  explore: { provider: PROVIDER, name: MODEL, reasoning: 'medium' },
};
