import { describe, expect, it } from 'vitest';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { QUESTION_WORDING } from '@/lib/protocol/startingTexts';
import { upgradeProtocol } from '@/lib/protocol/upgrade';
import { V5_THANK_YOU } from '@/lib/protocol/v5Words';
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

  const EXPECTED_FOLLOW_UP = {
    structured: `- Prioritize brevity and getting through the guide
- Ask only clarifying follow-ups (0-1 per question)
- Redirect tangents briefly: "Let's come back to..."`,
    standard: `- Balance getting through the guide with natural conversation
- Follow up once or twice on key insights, then move on
- Note interesting tangents to come back to once the questions are covered`,
    exploratory: `- Prioritize depth over coverage
- Follow emotional threads and probe underlying motivations (3+ follow-ups if rich)
- Chase interesting tangents immediately if relevant
- Treat the questions as a guide, not a checklist`,
  } as const;

  it('keeps what 5.4 told the interviewer, under plain titles, in plain words', () => {
    expect(protocol.instructions.map((block) => block.title)).toEqual(['How to ask', 'How far to follow up', 'Order of the interview', 'Interviewer manner']);
    expect(protocol.instructions[0].text).toBe(QUESTION_WORDING);
    for (const mode of ['structured', 'standard', 'exploratory'] as const) {
      expect(upgradeProtocol({ ...study, aiBehavior: mode }, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' }).instructions[1].text)
        .toBe(EXPECTED_FOLLOW_UP[mode]);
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
      fr: V5_THANK_YOU.fr('Night shifts'),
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

  it('fills only missing or blank consent translations, with the original words of the first offered language that has any', () => {
    const options = { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' } as const;
    const stored = {
      ...study,
      interviewLanguages: ['fr', 'ja', 'zh', 'en', 'ko', 'es'],
      consentTextTranslations: { en: ' English consent. ', ja: '', ko: '  \n', zh: '中文同意书。' },
    };
    for (const primary of [' Consentement.\nDeuxième ligne. ', ' \t']) {
      const result = validateProtocol(upgradeProtocol({ ...stored, consentText: primary }, options));
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      const fallback = primary.trim() ? primary : '中文同意书。';
      expect(result.protocol.consent.blocks[0].text).toEqual({ fr: fallback, ja: fallback, zh: '中文同意书。', en: ' English consent. ', ko: fallback, es: fallback });
      expect(renderConsentPage(result.protocol, 'ja').blocks[0]).toBe(fallback);
    }
  });

  it('omits a blank custom block rather than taking consent text from a language the study never offered', () => {
    const upgraded = upgradeProtocol({
      ...study, consentText: ' \n', interviewLanguages: ['en', 'fr', 'ja'], consentTextTranslations: { fr: '\t', ko: 'Not offered.' },
    }, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' });
    expect(renderConsentPage(upgraded, 'en').blocks[0]).toMatch(/^Interview Structure\n/);
    expect(validateProtocol(upgraded)).toMatchObject({ ok: true });
  });

  it.each([
    [[], 'thank them for taking part. Then ask'],
    [['Only one?'], 'there will be about 1 main question. Then ask'],
  ] as const)('announces only real main questions in the opening, with the right number: %j', (coreQuestions, wording) => {
    const upgraded = upgradeProtocol({ ...study, coreQuestions }, { defaultModel, transport: 'cloudflare-gateway', readingLanguage: 'en' });
    expect(upgraded.guide[0]).toMatchObject({ kind: 'opening', text: expect.stringContaining(wording) });
  });
});
