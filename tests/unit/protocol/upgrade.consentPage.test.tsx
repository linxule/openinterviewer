import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useStore } from '@/store';
import { studyLanguages } from '@/lib/i18n/languages';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import type { StudyConfig } from '@/types';
import { makeStudyConfig } from '../../fixtures/models';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import Consent from '@/components/Consent';

const ALL_LANGUAGES = makeStudyConfig({
  name: 'Classroom AI, spring',
  consentText: 'English consent text.\n\nYou may stop at any time.',
  interviewLanguages: ['en', 'zh', 'fr', 'ja', 'ko', 'es'],
  consentTextTranslations: {
    zh: '中文同意文本。', fr: 'Texte de consentement.', ja: '日本語の同意文です。', ko: '한국어 동의문입니다.', es: 'Texto de consentimiento.',
  },
  coreQuestions: ['One?', 'Two?', 'Three?'],
  voiceInput: 'installation',
  researcherContact: 'a.silva@uni.edu',
});

const FIXTURES: StudyConfig[] = [
  ALL_LANGUAGES,
  // No language setting: English, one question (the singular), no voice, no contact.
  makeStudyConfig({ consentText: 'Plain consent.', coreQuestions: ['Only one?'] }),
  makeStudyConfig({
    consentText: 'Texte en premier.',
    interviewLanguages: ['fr', 'en'],
    consentTextTranslations: { en: 'English second.' },
    coreQuestions: ['Un ?', 'Deux ?'],
    voiceInput: 'device',
    researcherContact: 'Équipe de recherche',
  }),
  makeStudyConfig({
    consentText: 'ブラウザの研究です。',
    interviewLanguages: ['ja', 'ko', 'es'],
    consentTextTranslations: { ko: '브라우저 연구입니다.', es: 'Estudio del navegador.' },
    coreQuestions: ['一?'],
    voiceInput: 'browser',
  }),
];

/**
 * The words a participant read on the 5.4 page: the page's text in document
 * order, with the outline's list numbers the browser draws, leaving out the
 * language picker (page furniture, not the study's words).
 */
function wordsOnPage(main: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node instanceof HTMLFieldSetElement) return;
    if (node instanceof HTMLLIElement && node.parentElement instanceof HTMLOListElement) {
      parts.push(`${[...node.parentElement.children].indexOf(node) + 1}.`);
    }
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.textContent ?? '');
    node.childNodes.forEach(walk);
  };
  walk(main);
  return collapse(parts.join(' '));
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

beforeEach(() => {
  sessionStorage.clear();
  useStore.setState(useStore.getInitialState(), true);
});

describe('an upgraded 5.4 study shows the words its 5.4 page showed', () => {
  it.each(FIXTURES.map((config) => [studyLanguages(config).join(', '), config] as const))(
    'in every language it offers (%s)',
    (_languages, config) => {
      const protocol = upgradeProtocol(config, { model: { provider: 'gemini', model: 'gemini-4-neon' }, readingLanguage: 'en' });
      for (const language of studyLanguages(config)) {
        useStore.getState().beginParticipantSession(config, 'participant-handle-upgrade-123456');
        useStore.getState().setParticipantLanguage(language);
        const { container } = render(<Consent />);
        const expected = wordsOnPage(container.querySelector('main')!);
        cleanup();

        const page = renderConsentPage(protocol, language);
        expect(page.blocks).not.toContain(null);
        expect(collapse([page.label, page.name, ...page.blocks, page.acceptLabel].join(' '))).toBe(expected);
      }
    },
  );
});
