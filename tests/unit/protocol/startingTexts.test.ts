import { describe, expect, it } from 'vitest';
import { INTERVIEW_LANGUAGES } from '@/lib/i18n/languages';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { STARTING_CONSENT_BLOCKS, STARTING_INSTRUCTIONS, startingProtocol } from '@/lib/protocol/startingTexts';
import { validateProtocol } from '@/lib/protocol/validate';

const base = {
  name: 'Night shifts',
  researchQuestion: 'How do nurses hand over?',
  model: { provider: 'claude', model: 'claude-haiku-5-5' },
  readingLanguage: 'en',
} as const;

describe('a new study', () => {
  it('starts as a protocol a save accepts, in every language it offers', () => {
    const protocol = startingProtocol({ ...base, languages: ['fr', 'ja'] });
    expect(validateProtocol(protocol)).toMatchObject({ ok: true });
    expect(renderConsentPage(protocol, 'ja').blocks.join('\n')).toContain('How do nurses hand over?');
  });

  it('discards unfinished interviews, runs every job on one model and starts with one short instruction', () => {
    const protocol = startingProtocol({ ...base, languages: ['en'] });
    expect(protocol.unfinished).toBe('discard');
    expect(new Set(Object.values(protocol.models).map((choice) => JSON.stringify(choice))).size).toBe(1);
    expect(protocol.instructions).toHaveLength(1);
    expect(protocol.instructions[0].text).toMatch(/^Ask one short question at a time /);
    expect(protocol.instructions[0].text).toContain('bridge a shift in thread with a few of their own words');
    expect(protocol.instructions[0].text).toContain('Follow what bears on the study — often a feeling, frustration, or tension — rather than an incidental detail');
    expect(protocol.instructions[0].text).toContain('Leave off-topic personal grief, health, or private hardship alone');
    expect(protocol.guide.map((item) => item.kind)).toEqual(['opening', 'closing']);
  });

  it('leaves out the research question sentence when there is none yet', () => {
    const page = renderConsentPage(startingProtocol({ ...base, researchQuestion: ' ', languages: ['en'] }), 'en');
    expect(page.blocks[0]).toBe('Thank you for participating in this research study.');
  });
});

describe('starting texts', () => {
  it('offer the sentence about keeping unfinished interviews in all six languages', () => {
    expect(Object.keys(STARTING_CONSENT_BLOCKS.keepUnfinished.text).sort()).toEqual([...INTERVIEW_LANGUAGES].sort());
  });

  it('offer the optional prototype-stimulus consent block in all six languages', () => {
    expect(Object.keys(STARTING_CONSENT_BLOCKS.aboutStimulus.text).sort()).toEqual([...INTERVIEW_LANGUAGES].sort());
    for (const lang of INTERVIEW_LANGUAGES) {
      expect(STARTING_CONSENT_BLOCKS.aboutStimulus.text[lang]?.trim().length).toBeGreaterThan(10);
    }
  });

  it('offer every technique the "Add instructions" list names, each with words', () => {
    expect(STARTING_INSTRUCTIONS.map((block) => block.title)).toEqual([
      'Planned probes', 'Structured order', 'Reflecting back', 'A closing summary', 'A debrief',
      'Support information', 'Neutral stance', 'Concrete incidents', 'Plain language', 'How to word questions',
    ]);
    expect(STARTING_INSTRUCTIONS.every((block) => block.text.trim().length > 0)).toBe(true);
  });
});
