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
    ['an unknown guide item kind', (p: Protocol) => { (p.guide[0] as { kind: string }).kind = 'section'; },
      { kind: 'invalid', path: ['guide', 0, 'kind'] }],
    ['a provider the app cannot call', (p: Protocol) => { (p.models.reading as { provider: string }).provider = 'mistral'; },
      { kind: 'invalid', path: ['models', 'reading', 'provider'] }],
    ['an unknown thinking effort on an analysis job', (p: Protocol) => { (p.models.reading as { effort: string }).effort = 'turbo'; },
      { kind: 'invalid', path: ['models', 'reading', 'effort'] }],
    ['an unknown conversationReasoning value', (p: Protocol) => { (p as { conversationReasoning: string }).conversationReasoning = 'turbo'; },
      { kind: 'invalid', path: ['conversationReasoning'] }],
    ['a colour that is not one of the palette\'s', (p: Protocol) => { (p as { ground: string }).ground = '#FF00FF'; },
      { kind: 'invalid', path: ['ground'] }],
    ['an unsafe non-HTTPS stimulus URL', (p: Protocol) => {
      p.stimulus = { title: 'Checkout', task: 'Try buying an item', source: { kind: 'url', url: 'http://example.com/proto' } };
    }, { kind: 'invalid', path: ['stimulus', 'source', 'url'] }],
    ['a javascript: stimulus URL', (p: Protocol) => {
      p.stimulus = { title: 'Checkout', task: 'Try buying an item', source: { kind: 'url', url: 'javascript:alert(1)' } };
    }, { kind: 'invalid', path: ['stimulus', 'source', 'url'] }],
    ['an HTML stimulus without a 64-hex sha256', (p: Protocol) => {
      p.stimulus = { title: 'Prototype', task: 'Click through', source: { kind: 'html', stimulusId: 'stim-1', sha256: 'not-hex' } };
    }, { kind: 'invalid', path: ['stimulus', 'source', 'sha256'] }],
    ['an HTML stimulus with an invalid stimulusId', (p: Protocol) => {
      p.stimulus = { title: 'Prototype', task: 'Click through', source: { kind: 'html', stimulusId: '../escape', sha256: 'a'.repeat(64) } };
    }, { kind: 'invalid', path: ['stimulus', 'source', 'stimulusId'] }],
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
    ['aspect guide items with probes', (p: Protocol) => {
      p.guide.splice(1, 0, { id: 'aspect-handover', kind: 'aspect', text: 'What gets left unsaid during shift handover', probes: ['Ask about a recent night shift'] });
    }],
    ['an external HTTPS prototype stimulus', (p: Protocol) => {
      p.stimulus = { title: 'Shift board prototype', task: 'Walk through handing over two open tasks.', source: { kind: 'url', url: 'https://proto.example.edu/board' } };
    }],
    ['an uploaded HTML prototype stimulus reference', (p: Protocol) => {
      p.stimulus = { title: 'Interactive mock', task: 'Complete step 1 and step 2.', source: { kind: 'html', stimulusId: 'stim_01', sha256: 'b'.repeat(64) } };
    }],
  ])('%s', (_name, change) => {
    expect(validateProtocol(draft(change))).toMatchObject({ ok: true });
  });

  it('drops words for a language the study no longer offers instead of refusing them', () => {
    const result = validateProtocol(draft((p) => { p.languages = ['en']; }));
    expect(result.ok && result.protocol.consent.acceptLabel).toEqual({ en: 'I consent — begin the interview' });
    expect(result.ok && Object.keys(result.protocol.thankYou)).toEqual(['en']);
  });

  it('accepts every official thinking effort on any listed or unlisted model without static gating and normalizes interview effort with conversationReasoning', () => {
    const result = validateProtocol(draft((p) => {
      p.models.interview = { provider: 'gemini', model: 'gemini-custom-unlisted', effort: 'max' };
      p.models.reading = { provider: 'claude', model: 'claude-haiku-4-5', effort: 'xhigh' };
      p.models.crossCase = { provider: 'openai', model: 'gpt-unlisted-9', effort: 'none' };
      p.models.explore = { provider: 'openrouter', model: 'qwen/qwen3.6-plus', effort: 'minimal' };
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected valid protocol');
    expect(result.protocol.conversationReasoning).toBe('max');
    expect(result.protocol.models).toEqual({
      interview: { provider: 'gemini', model: 'gemini-custom-unlisted', effort: 'max' },
      reading: { provider: 'claude', model: 'claude-haiku-4-5', effort: 'xhigh' },
      crossCase: { provider: 'openai', model: 'gpt-unlisted-9', effort: 'none' },
      explore: { provider: 'openrouter', model: 'qwen/qwen3.6-plus', effort: 'minimal' },
    });
  });
});
