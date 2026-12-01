// @vitest-environment node
// Interview languages: the shared helpers and the 6.0 participant dictionaries (lib/i18n/).

import { describe, expect, it } from 'vitest';
import { makeStudyConfig } from '../fixtures/models';
import {
  consentTextFor,
  INTERVIEW_LANGUAGES,
  isInterviewLanguage,
  LANGUAGE_TAGS,
  preferredStudyLanguage,
  studyLanguages,
  thankYouTextFor,
} from '@/lib/i18n/languages';
import { MESSAGES, type Messages } from '@/lib/i18n/messages';
import { buildInterviewerPrompt } from '@/lib/prompts/interview';
import { makeProtocol } from '../fixtures/protocol';

const multilingual = makeStudyConfig({
  consentText: 'English consent.',
  thankYouText: 'English thanks.',
  interviewLanguages: ['en', 'ja', 'zh'],
  consentTextTranslations: { ja: '日本語の同意文。', zh: '中文知情同意书。' },
  thankYouTextTranslations: { ja: 'ありがとうございました。' },
});

describe('language helpers', () => {
  it('a 5.x study without the setting defaults to English', () => {
    const legacy = makeStudyConfig();
    expect(studyLanguages(legacy)).toEqual(['en']);
    expect(isInterviewLanguage('ja')).toBe(true);
    expect(isInterviewLanguage('de')).toBe(false);
    expect(LANGUAGE_TAGS.zh).toBe('zh-Hans');
  });

  it('picks the consent and thank-you text of each language in a 5.x study', () => {
    expect(consentTextFor(multilingual, 'en')).toBe('English consent.');
    expect(consentTextFor(multilingual, 'ja')).toBe('日本語の同意文。');
    expect(thankYouTextFor(multilingual, 'ja')).toBe('ありがとうございました。');
    expect(thankYouTextFor(multilingual, 'zh')).toBeUndefined();
  });

  it('preselects the study language matching the browser, else the default', () => {
    expect(preferredStudyLanguage(multilingual, ['zh-TW', 'en'])).toBe('zh');
    expect(preferredStudyLanguage(multilingual, ['de-DE', 'ja-JP'])).toBe('ja');
    expect(preferredStudyLanguage(multilingual, ['de-DE'])).toBe('en');
  });

  it('names the participant language in the 6.0 interviewer prompt', () => {
    const protocol = makeProtocol({ languages: ['en', 'ja'] });
    const prompt = buildInterviewerPrompt({ protocol, language: 'ja', turns: [], minutesSinceConsent: 0 });
    expect(prompt.system).toContain('Japanese (日本語)');
  });
});

describe('participant dictionaries', () => {
  function leaves(value: unknown, path: string[] = []): Array<[string, unknown]> {
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).flatMap(([key, child]) => leaves(child, [...path, key]));
    }
    return [[path.join('.'), value]];
  }
  const sample = (entry: unknown): string => typeof entry === 'function'
    ? String((entry as (...args: unknown[]) => unknown)('Sample', 'Model X', 'Provider Y'))
    : String(entry);

  it('every language has every message, non-empty and without an unfilled placeholder', () => {
    const english = leaves(MESSAGES.en).map(([key]) => key).sort();
    for (const [language, messages] of Object.entries(MESSAGES) as Array<[string, Messages]>) {
      const entries = leaves(messages);
      expect(entries.map(([key]) => key).sort(), language).toEqual(english);
      for (const [key, entry] of entries) {
        const text = sample(entry);
        expect(text.trim().length, `${language}.${key}`).toBeGreaterThan(0);
        expect(text, `${language}.${key}`).not.toMatch(/\[[^\]]*\]|undefined|\$\{/);
      }
    }
  });
});
