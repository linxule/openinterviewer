// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildCrossCasePrompt } from '@/lib/prompts/reading';
import { crossCaseFromReply, patternCounts } from '@/lib/reading/crossCase';
import type { EffectivePassage } from '@/lib/reading/passages';
import type { Protocol } from '@/lib/protocol/types';
import type { ResearcherDecision } from '@/lib/reading/types';

const protocol: Pick<Protocol, 'researchQuestion' | 'reading'> = {
  researchQuestion: 'How do people get to work when transport fails?',
  reading: {
    focus: 'Mark what people did when the bus failed them.',
    codebook: [{ id: 'code-walk', label: 'Walking', definition: 'Going on foot instead', addedBy: 'person-a' }],
    language: 'en',
  },
};

function passage(id: string, text: string): EffectivePassage {
  return { id, text, code: { codeId: 'code-walk' } };
}

// Interview 3 is the planted deviant case: it never walks.
const cases = [
  { interviewId: 'i-1', number: 1, passages: [passage('a1', 'I walked.'), passage('a2', 'Some days I just stayed home.')] },
  { interviewId: 'i-2', number: 2, passages: [passage('b1', 'Walking was fine.')] },
  { interviewId: 'i-3', number: 3, passages: [passage('c1', 'I would never walk that far; I took a taxi every time.')] },
  { interviewId: 'i-4', number: 4, passages: [] },
];
const sources = cases.map((entry) => ({ interviewId: entry.interviewId, passageIds: entry.passages.map((p) => p.id) }));

const reply = {
  patterns: [{
    heading: 'Walking replaces the bus',
    centralIdea: 'When the bus fails, people walk.',
    supporting: ['1.1', '2.1'],
    challenging: ['1.2', '3.1', '9.9'],
  }],
  divergences: [{ topic: 'Cost', positions: [{ description: 'Pays for a taxi', passages: ['3.1'] }] }],
  limitations: ['Four interviews.'],
};

describe('a cross-case reading', () => {
  it('gives the model every passage, the deviant one included, by a ref it can cite, and names interviews with none', () => {
    const { input, refs } = buildCrossCasePrompt(protocol, cases);
    const data = JSON.parse(input);
    expect(data.interviews.find((entry: { interview: number }) => entry.interview === 3).passages).toEqual([
      { ref: '3.1', located: true, codebookCode: 'Walking', proposedCode: null, text: 'I would never walk that far; I took a taxi every time.' },
    ]);
    expect(data.interviewsWithNoPassage).toEqual([4]);
    expect(refs.get('3.1')).toBe('c1');
  });

  it('distinguishes located participant quotations from unlocated model suggestions in the comparison prompt', () => {
    const locatedPrompt = buildCrossCasePrompt(protocol, [
      { interviewId: 'i-1', number: 1, passages: [{ id: 'p-1', text: 'I work at night.', code: null, located: true }] },
    ]);
    const unlocatedPrompt = buildCrossCasePrompt(protocol, [
      { interviewId: 'i-1', number: 1, passages: [{ id: 'p-1', text: 'I work at night.', code: null, located: false }] },
    ]);
    expect(locatedPrompt.input).not.toBe(unlocatedPrompt.input);
    const unlocatedData = JSON.parse(unlocatedPrompt.input);
    expect(unlocatedData.interviews[0].passages[0]).toMatchObject({
      ref: '1.1',
      located: false,
      text: 'I work at night.',
    });
    expect(unlocatedPrompt.system).toMatch(/located/i);
  });

  it('counts an interview that both supports and challenges in both, and one with no cited passage in neither', () => {
    const { refs } = buildCrossCasePrompt(protocol, cases);
    const reading = crossCaseFromReply(reply, refs);
    const [pattern] = reading.patterns;
    // An unknown ref names no passage and is not kept.
    expect(pattern).toEqual({ id: '1', heading: 'Walking replaces the bus', centralIdea: 'When the bus fails, people walk.',
      supporting: ['a1', 'b1'], challenging: ['a2', 'c1'] });
    expect(reading.divergences).toEqual([{ topic: 'Cost', positions: [{ description: 'Pays for a taxi', passages: ['c1'] }] }]);

    expect(patternCounts(pattern, sources, [])).toEqual({ supported: 2, challenged: 2, noPassageCited: 1 });

    const excluded: ResearcherDecision = { target: { kind: 'passage', passageId: 'c1' }, change: { kind: 'exclude' }, version: 1, by: 'person-b', at: 1 };
    expect(patternCounts(pattern, sources, [excluded])).toEqual({ supported: 2, challenged: 1, noPassageCited: 2 });
  });

  it('refuses a reply that is not the cross-case format', () => {
    const { refs } = buildCrossCasePrompt(protocol, cases);
    expect(() => crossCaseFromReply({ ...reply, patterns: [{ heading: 'x' }] }, refs)).toThrow();
  });
});
