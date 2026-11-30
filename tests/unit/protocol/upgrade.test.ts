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
  const defaultModel = { provider: 'claude', model: 'claude-haiku-5-5' } as const;
  const protocol = upgradeProtocol(study, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'fr' });

  // The only words the upgrade changes in what 5.4 told the interviewer: the ones naming machinery the researcher never saw.
  const PLAIN: [string, string][] = [
    ['a profile field that has preset options', 'a background detail in the guide that has preset options'],
    ['beyond the profile fields listed', 'beyond the background details the guide asks about'],
    ['script completion', 'getting through the guide'],
    ['for the Exploration phase later', 'to come back to once the questions are covered'],
    ['Treat the script as a guide', 'Treat the questions as a guide'],
  ];
  const plain = (text: string) => PLAIN.reduce((words, [from, to]) => words.replace(from, to), text);
  const body = (prompt: string) => prompt.slice(prompt.indexOf('\n') + 1);

  it('keeps what 5.4 told the interviewer, under plain titles, in plain words', () => {
    expect(protocol.instructions.map((block) => block.title)).toEqual(['How to ask', 'How far to follow up', 'Order of the interview', 'Interviewer manner']);
    expect(protocol.instructions[0].text).toBe(plain(body(QUESTION_CRAFT)));
    for (const mode of ['structured', 'standard', 'exploratory'] as const) {
      expect(upgradeProtocol({ ...study, aiBehavior: mode }, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' }).instructions[1].text)
        .toBe(plain(body(getAIBehaviorInstruction(mode))));
    }
    expect(protocol.instructions.at(-1)!.text).toBe('Be warm.\nUse their words.');
    const everything = JSON.stringify([protocol.instructions, protocol.guide]);
    for (const machinery of [/craft/i, /\bmode\b/i, /phase/i, /flow/i, /5\.4/, /shouldConclude/, /profile field/i, /script/i, /\[topic\]/]) {
      expect(everything).not.toMatch(machinery);
    }
  });

  it('turns the 5.4 flow into a guide: opening, profile items, the questions in order, then the closing questions', () => {
    expect(protocol.guide.map((item) => item.kind)).toEqual(['opening', 'profile', 'profile', 'question', 'question', 'closing', 'closing']);
    expect(protocol.guide.filter((item) => item.kind === 'question').map((item) => item.kind === 'question' && item.text))
      .toEqual(['How did the shift start?', 'What happened next?']);
    expect(protocol.guide[1]).toMatchObject({ id: 'role', field: { label: 'Current Role', extractionHint: 'Their role', required: true, options: ['Nurse', 'Doctor'] } });
    expect(protocol.guide[0]).toMatchObject({
      text: 'In one or two brief sentences, thank them for taking part and say there will be about 2 main questions. Then ask one plain, open question about their current role and context, without praising or evaluating, so that it does not feel like a form.',
    });
    expect(protocol.guide.slice(-2).map((item) => item.kind === 'closing' && item.text)).toEqual([
      'Is there anything else about what we have talked about that you\'d like to explore or share?',
      'As a final question - do you have any feedback for the researchers about this study or interview experience?',
    ]);
    expect(new Set(protocol.guide.map((item) => item.id)).size).toBe(protocol.guide.length);
  });

  it('gives every job the model the study stored and keeps the settings that carry over', () => {
    expect(Object.values(protocol.models)).toEqual(Array(4).fill({ provider: 'gemini', model: 'gemini-3.8-flash' }));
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
    expect(validateProtocol(upgradeProtocol(large, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' }))).toMatchObject({ ok: true });
  });
});
