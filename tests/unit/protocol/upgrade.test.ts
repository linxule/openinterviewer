import { describe, expect, it } from 'vitest';
import { getAIBehaviorInstruction, QUESTION_CRAFT } from '@/lib/prompts/interview';
import { MESSAGES } from '@/lib/i18n/messages';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import { validateProtocol } from '@/lib/protocol/validate';
import { makeStudyConfig } from '../../fixtures/models';

const study = makeStudyConfig({
  name: 'Night shifts',
  aiBehavior: 'exploratory',
  enableReasoning: true,
  interviewerInstructions: 'Be warm.\nUse their words.',
  coreQuestions: ['How did the shift start?', 'What happened next?'],
  profileSchema: [
    { id: 'role', label: 'Current Role', extractionHint: 'Their role', required: true, options: ['Nurse', 'Doctor'] },
    { id: 'years', label: 'Years', extractionHint: 'Years in post', required: false },
  ],
  interviewLanguages: ['en', 'fr'],
  consentTextTranslations: { fr: 'Consentement.' },
  thankYouText: '  Thank you, really.  ',
  linksEnabled: false,
  linkExpiration: '7days',
  parentStudyId: 'study-parent',
});

describe('upgradeProtocol', () => {
  const model = { provider: 'claude', model: 'claude-haiku-5-5' } as const;
  const protocol = upgradeProtocol(study, { model, readingLanguage: 'fr' });

  it('writes the 5.4 interviewer texts as instruction blocks, the researcher\'s manner untouched', () => {
    const texts = protocol.instructions.map((block) => `${block.title}\n${block.text}`);
    expect(texts).toContain(QUESTION_CRAFT.replace(':\n', '\n'));
    expect(texts).toContain(getAIBehaviorInstruction('exploratory'));
    expect(protocol.instructions.at(-1)!.text).toBe('Be warm.\nUse their words.');
  });

  it('turns the 5.4 flow into a guide: opening, profile items, the questions in order, then the closing questions', () => {
    expect(protocol.guide.map((item) => item.kind)).toEqual(['opening', 'profile', 'profile', 'question', 'question', 'closing', 'closing']);
    expect(protocol.guide.filter((item) => item.kind === 'question').map((item) => item.kind === 'question' && item.text))
      .toEqual(['How did the shift start?', 'What happened next?']);
    expect(protocol.guide[1]).toMatchObject({ id: 'role', field: { label: 'Current Role', extractionHint: 'Their role', required: true, options: ['Nurse', 'Doctor'] } });
    expect(protocol.guide[0]).toMatchObject({ text: expect.stringContaining('about 2 main questions') });
    expect(protocol.guide[0]).toMatchObject({ text: expect.stringContaining('gathers their current role and context') });
    expect(new Set(protocol.guide.map((item) => item.id)).size).toBe(protocol.guide.length);
  });

  it('gives every job the model its caller names and keeps the settings that carry over', () => {
    expect(Object.values(protocol.models)).toEqual(Array(4).fill({ provider: 'claude', model: 'claude-haiku-5-5' }));
    expect(protocol).toMatchObject({
      conversationReasoning: 'medium',
      unfinished: 'discard',
      voice: 'off',
      languages: ['en', 'fr'],
      parentStudyId: 'study-parent',
      reading: { codebook: [], language: 'fr' },
    });
    expect(protocol).not.toHaveProperty('linkExpiration');
    expect(protocol).not.toHaveProperty('linksEnabled');
  });

  it('stores the thank-you page as words: the researcher\'s text as shown, else the 5.4 fallback', () => {
    expect(protocol.thankYou).toEqual({
      en: 'Thank you, really.',
      fr: MESSAGES.fr.defaults.thankYouText('Night shifts'),
    });
  });

  it('produces a protocol a save accepts, also for a study at the 5.4 size limit', () => {
    expect(validateProtocol(protocol)).toMatchObject({ ok: true });
    const large = makeStudyConfig({
      consentText: 'あ'.repeat(20_000),
      interviewLanguages: ['ja', 'zh'],
      consentTextTranslations: { zh: '中'.repeat(20_000) },
      coreQuestions: Array.from({ length: 50 }, (_, index) => `Question ${index}`),
      profileSchema: Array.from({ length: 50 }, (_, index) => ({ id: `f${index}`, label: `Field ${index}`, extractionHint: 'hint', required: index % 2 === 0 })),
    });
    expect(validateProtocol(upgradeProtocol(large, { model, readingLanguage: 'en' }))).toMatchObject({ ok: true });
  });
});
