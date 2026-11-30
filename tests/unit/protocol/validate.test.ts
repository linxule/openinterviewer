import { describe, expect, it } from 'vitest';
import type { Protocol } from '@/lib/protocol/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import { PROTOCOL_LIMITS, validateProtocol } from '@/lib/protocol/validate';

function draft(change: (protocol: Protocol) => void = () => {}): Protocol {
  const protocol = startingProtocol({
    name: 'Night shifts',
    researchQuestion: 'How do nurses hand over?',
    languages: ['en', 'fr'],
    model: { provider: 'claude', model: 'claude-haiku-5-5' },
    readingLanguage: 'en',
  });
  change(protocol);
  return protocol;
}

describe('validateProtocol refuses', () => {
  it.each([
    ['a consent block with no text in an offered language', (p: Protocol) => { p.consent.blocks[1].text.fr = '  '; },
      { kind: 'missing-translation', path: ['consent', 'blocks', 1, 'text'], language: 'fr' }],
    ['a missing accept button in an offered language', (p: Protocol) => { delete p.consent.acceptLabel.fr; },
      { kind: 'missing-translation', path: ['consent', 'acceptLabel'], language: 'fr' }],
    ['a missing thank-you page in an offered language', (p: Protocol) => { delete p.thankYou.en; },
      { kind: 'missing-translation', path: ['thankYou'], language: 'en' }],
    ['an empty language list', (p: Protocol) => { (p as { languages: string[] }).languages = []; },
      { kind: 'no-languages' }],
    ['an over-long block', (p: Protocol) => { p.consent.blocks[0].text.en = 'x'.repeat(PROTOCOL_LIMITS.consentBlock + 1); },
      { kind: 'too-long', path: ['consent', 'blocks', 0, 'text', 'en'], max: PROTOCOL_LIMITS.consentBlock }],
    ['two guide items with one id', (p: Protocol) => { p.guide[1].id = p.guide[0].id; },
      { kind: 'duplicate-id', path: ['guide', 1, 'id'] }],
    ['a provider the app cannot call', (p: Protocol) => { (p.models.reading as { provider: string }).provider = 'mistral'; },
      { kind: 'invalid', path: ['models', 'reading', 'provider'] }],
    ['a colour that is not one of the palette\'s', (p: Protocol) => { (p as { ground: string }).ground = '#FF00FF'; },
      { kind: 'invalid', path: ['ground'] }],
  ])('%s', (_name, change, problem) => {
    const result = validateProtocol(draft(change));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems).toContainEqual(problem);
  });

  it('a protocol over the stored size bound', () => {
    const result = validateProtocol(draft((p) => {
      p.instructions = Array.from({ length: PROTOCOL_LIMITS.instructions }, () => ({ title: 'Long', text: '字'.repeat(PROTOCOL_LIMITS.instructionText) }));
    }));
    expect(!result.ok && result.problems).toEqual([{ kind: 'too-large', max: PROTOCOL_LIMITS.bytes }]);
  });

  it('something that is not a protocol', () => {
    expect(validateProtocol('protocol')).toEqual({ ok: false, problems: [{ kind: 'invalid', path: [] }] });
  });
});

describe('validateProtocol accepts what the researcher decides', () => {
  it.each([
    ['no consent blocks at all', (p: Protocol) => { p.consent.blocks = []; }],
    ['no guide and no instructions', (p: Protocol) => { p.guide = []; p.instructions = []; }],
    ['empty description, topics and research question', (p: Protocol) => { p.description = ''; p.topicAreas = []; p.researchQuestion = ''; }],
    ['a model the study form does not list', (p: Protocol) => { p.models.interview = { provider: 'openai', model: 'gpt-unlisted-9' }; }],
    ['readings in a language participants are not offered', (p: Protocol) => { p.reading.language = 'ko'; }],
    ['keeping unfinished interviews without saying so on the consent page', (p: Protocol) => { p.unfinished = 'keep'; }],
    ['a colour of its own', (p: Protocol) => { p.ground = 'plum'; }],
  ])('%s', (_name, change) => {
    expect(validateProtocol(draft(change))).toMatchObject({ ok: true });
  });

  it('drops words for a language the study no longer offers instead of refusing them', () => {
    const result = validateProtocol(draft((p) => { p.languages = ['en']; }));
    expect(result.ok && result.protocol.consent.acceptLabel).toEqual({ en: 'I consent — begin the interview' });
    expect(result.ok && Object.keys(result.protocol.thankYou)).toEqual(['en']);
  });
});
