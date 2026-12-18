// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildCrossCasePrompt } from '@/lib/prompts/reading';
import { crossCaseFromReply, groupPatternCounts, patternCounts } from '@/lib/reading/crossCase';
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

  it('reads exactly as before when no groups, or an empty list of groups, is given', () => {
    const plain = buildCrossCasePrompt(protocol, cases);
    const data = JSON.parse(plain.input);
    expect(Object.keys(data)).toEqual(['researchQuestion', 'focus', 'codebook', 'interviews', 'interviewsWithNoPassage']);
    expect(Object.keys(data.interviews[0])).toEqual(['interview', 'passages']);
    expect(plain.system).not.toMatch(/groups/);
    const empty = buildCrossCasePrompt(protocol, cases, []);
    expect({ system: empty.system, input: empty.input }).toEqual({ system: plain.system, input: plain.input });
  });

  it('labels each interview with its group, names the unmarked ones group by group, and asks for no counts', () => {
    const groups = [
      { id: 'conducted', label: 'Conducted here', interviewNumbers: [1, 2] },
      { id: 'imported', label: 'Imported', interviewNumbers: [3, 4] },
    ];
    const { system, input, refs } = buildCrossCasePrompt(protocol, cases, groups);
    const data = JSON.parse(input);
    expect(data.groups).toEqual([
      { group: 'Conducted here', interviews: [1, 2] },
      { group: 'Imported', interviews: [3, 4] },
    ]);
    expect(data.interviews.map((entry: { interview: number; group: string }) => [entry.interview, entry.group])).toEqual([
      [1, 'Conducted here'], [2, 'Conducted here'], [3, 'Imported'],
    ]);
    expect(data.interviewsWithNoPassage).toEqual([4]);
    expect(data.interviewsWithNoPassageByGroup).toEqual([
      { group: 'Conducted here', interviews: [] },
      { group: 'Imported', interviews: [4] },
    ]);
    // The passages and their refs are the ungrouped ones: a group changes what is asked, not what is cited.
    expect(data.interviews[2].passages).toEqual(JSON.parse(buildCrossCasePrompt(protocol, cases).input).interviews[2].passages);
    expect([...refs]).toEqual([...buildCrossCasePrompt(protocol, cases).refs]);
    expect(system).toContain('named groups');
    expect(system).toContain('Cite passages only by their refs');
    expect(system).toContain('do not count interviews in a group');
    // A group's id is the store's handle, not something the model is shown.
    expect(input).not.toContain('"conducted"');
  });

  it('counts a pattern inside each group from the passages its own interviews gave', () => {
    const { refs } = buildCrossCasePrompt(protocol, cases);
    const [pattern] = crossCaseFromReply(reply, refs).patterns;
    const groups = [
      { id: 'conducted', label: 'Conducted here', interviewIds: ['i-1', 'i-2'] },
      { id: 'imported', label: 'Imported', interviewIds: ['i-3', 'i-4', 'i-deleted'] },
    ];
    expect(groupPatternCounts(pattern, sources, groups)).toEqual([
      { id: 'conducted', label: 'Conducted here', interviews: 2, supported: 2, challenged: 1, noPassageCited: 0 },
      // Interview 3 only challenges and interview 4 gave no passage; an interview the run did not read is not counted.
      { id: 'imported', label: 'Imported', interviews: 2, supported: 0, challenged: 1, noPassageCited: 1 },
    ]);
    // The groups divide the whole: their counts add up to the pattern's.
    const whole = patternCounts(pattern, sources, []);
    const parts = groupPatternCounts(pattern, sources, groups);
    expect(parts.reduce((sum, part) => sum + part.supported, 0)).toBe(whole.supported);
    expect(parts.reduce((sum, part) => sum + part.challenged, 0)).toBe(whole.challenged);
    expect(parts.reduce((sum, part) => sum + part.noPassageCited, 0)).toBe(whole.noPassageCited);

    const excluded: ResearcherDecision = { target: { kind: 'passage', passageId: 'c1' }, change: { kind: 'exclude' }, version: 1, by: 'person-b', at: 1 };
    expect(groupPatternCounts(pattern, sources, groups, [excluded])[1]).toMatchObject({ challenged: 0, noPassageCited: 2 });
  });
});
