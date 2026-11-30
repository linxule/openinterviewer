import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { LocalizedText, Protocol } from './types';

/** A text in one language, or null when it has no words there. */
export function textIn(text: LocalizedText, language: InterviewLanguage): string | null {
  const value = text[language];
  return value !== undefined && value.trim() !== '' ? value : null;
}

/**
 * The consent page in one language, as the participant reads it and the
 * researcher previews it. A null piece has no words in this language: only an
 * unsaved draft can have one, because a save refuses it.
 */
export interface ConsentPageView {
  language: InterviewLanguage;
  label: string | null;
  /** The study's name, the page heading. */
  name: string;
  blocks: (string | null)[];
  acceptLabel: string | null;
}

export function renderConsentPage(protocol: Protocol, language: InterviewLanguage): ConsentPageView {
  const { consent } = protocol;
  return {
    language,
    label: textIn(consent.label, language),
    name: protocol.name,
    blocks: consent.blocks.map((block) => textIn(block.text, language)),
    acceptLabel: textIn(consent.acceptLabel, language),
  };
}
