// Interview languages: the languages a study offers its participants. Pure and
// dependency-free, so the participant pages, the API routes, the prompts and
// the Durable Object conversion share one definition.

import type { StudyConfig } from '@/types';

export const INTERVIEW_LANGUAGES = ['en', 'zh', 'fr', 'ja', 'ko', 'es'] as const;
export type InterviewLanguage = (typeof INTERVIEW_LANGUAGES)[number];

/** The language every study without a language setting uses. */
export const DEFAULT_INTERVIEW_LANGUAGE: InterviewLanguage = 'en';

/** How the language names itself; shown in the participant's picker. */
export const LANGUAGE_NATIVE_NAMES: Record<InterviewLanguage, string> = {
  en: 'English',
  zh: '简体中文',
  fr: 'Français',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
};

/** English names, for model instructions and the files: they say which spoken form is meant. */
export const LANGUAGE_ENGLISH_NAMES: Record<InterviewLanguage, string> = {
  en: 'English',
  zh: 'Simplified Chinese (Mandarin)',
  fr: 'French',
  ja: 'Japanese',
  ko: 'Korean',
  es: 'Spanish',
};

/** A language's English name on a researcher's screen: "Simplified Chinese", "French". */
export function languageName(language: InterviewLanguage): string {
  return LANGUAGE_ENGLISH_NAMES[language].replace(/ \(.*\)$/, '');
}

/** BCP 47 tags for `<html lang>` and speech recognition. */
export const LANGUAGE_TAGS: Record<InterviewLanguage, string> = {
  en: 'en',
  zh: 'zh-Hans',
  fr: 'fr',
  ja: 'ja',
  ko: 'ko',
  es: 'es',
};

export function isInterviewLanguage(value: unknown): value is InterviewLanguage {
  return typeof value === 'string' && (INTERVIEW_LANGUAGES as readonly string[]).includes(value);
}

type LanguageConfig = Pick<StudyConfig, 'interviewLanguages' | 'consentText' | 'consentTextTranslations' | 'thankYouText' | 'thankYouTextTranslations'>;

/** The study's languages in the researcher's order; the first is the default. */
export function studyLanguages(config: Pick<StudyConfig, 'interviewLanguages'>): InterviewLanguage[] {
  const languages = config.interviewLanguages;
  return languages && languages.length > 0 ? [...languages] : [DEFAULT_INTERVIEW_LANGUAGE];
}

/** The consent text shown and hashed for one language in a 5.x study. */
export function consentTextFor(config: LanguageConfig, language: InterviewLanguage): string {
  const languages = studyLanguages(config);
  if (language === languages[0]) return config.consentText || '';
  return config.consentTextTranslations?.[language] ?? '';
}

/** The researcher's thank-you text for one language in a 5.x study; undefined means the generated default. */
export function thankYouTextFor(config: LanguageConfig, language: InterviewLanguage): string | undefined {
  const languages = studyLanguages(config);
  if (language === languages[0]) return config.thankYouText;
  return config.thankYouTextTranslations?.[language];
}

/** The best study language for a browser's preferred languages, else the study default. */
export function preferredStudyLanguage(
  config: Pick<StudyConfig, 'interviewLanguages'>,
  browserLanguages: readonly string[],
): InterviewLanguage {
  const languages = studyLanguages(config);
  for (const tag of browserLanguages) {
    const primary = tag.toLowerCase().split('-')[0];
    const match = languages.find((language) => language === primary);
    if (match) return match;
  }
  return languages[0];
}
