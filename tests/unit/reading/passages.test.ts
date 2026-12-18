// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  codeMatrix,
  effectivePassages,
  selectPinnedReading,
  type EffectivePassage,
  type ModelPassage,
  type PersonPassage,
} from '@/lib/reading/passages';
import type { Code } from '@/lib/protocol/types';
import type { PassageChange, PassageCode, ResearcherDecision } from '@/lib/reading/types';

const codebook: Code[] = [
  { id: 'code-delay', label: 'Delay', addedBy: 'person-a' },
  { id: 'code-cost', label: 'Cost', addedBy: 'person-a' },
];
const span = { turn: 3, start: 0, end: 5 };

function modelPassage(id: string, readingId: string, code: PassageCode | null): ModelPassage {
  return { id, interviewId: 'interview-1', text: 'words', source: 'reading', readingId, span, code, modelReason: 'Why.' };
}

function personPassage(id: string, code: PersonPassage['code']): PersonPassage {
  return { id, interviewId: 'interview-1', text: 'marked words', source: 'person', by: 'person-b', span, code };
}

function decision(passageId: string, change: PassageChange | null): ResearcherDecision {
  return { target: { kind: 'passage', passageId }, change, version: 1, by: 'person-b', at: 1 };
}

function effective(id: string, code: PassageCode | null): EffectivePassage {
  return { id, text: 'words', code };
}

describe('effective passages of one interview', () => {
  it('holds a person\'s passage on an interview that has no reading, and the code counts include it', () => {
    const passages = effectivePassages([], [personPassage('person-1', { codeId: 'code-cost' })], []);
    expect(passages).toEqual([{ id: 'person-1', text: 'marked words', code: { codeId: 'code-cost' }, located: true }]);

    expect(codeMatrix(codebook, [{ interviewId: 'interview-1', number: 1, passages }])).toEqual([
      { code: { codeId: 'code-delay' }, cells: [[]], interviews: 0 },
      { code: { codeId: 'code-cost' }, cells: [['person-1']], interviews: 1 },
    ]);
  });

  it('takes the pinned reading\'s passages and each person\'s passage, and a decision excludes or recodes but never rewords', () => {
    const passages = effectivePassages([
      modelPassage('model-1', 'reading-2', { codeId: 'code-delay' }),
      modelPassage('model-2', 'reading-2', { proposed: 'Weather' }),
      { ...modelPassage('model-3', 'reading-2', null), span: null },
    ], [personPassage('person-1', null)], [
      decision('model-2', { kind: 'exclude' }),
      decision('model-3', { kind: 'set-code', code: { codeId: 'code-cost' } }),
      decision('person-1', { kind: 'set-code', code: { codeId: 'code-delay' } }),
    ]);
    expect(passages).toEqual([
      { id: 'model-1', text: 'words', code: { codeId: 'code-delay' }, located: true },
      { id: 'model-3', text: 'words', code: { codeId: 'code-cost' }, located: false },
      { id: 'person-1', text: 'marked words', code: { codeId: 'code-delay' }, located: true },
    ]);
  });
});

describe('a reading-model lens on one interview', () => {
  const sonnet = { provider: 'claude', model: 'claude-sonnet-4-6' } as const;
  const carbon = { provider: 'gemini', model: 'gemini-4-carbon' } as const;
  const readings = [
    { id: 'reading-sonnet', generation: 1, state: 'complete', model: sonnet },
    { id: 'reading-carbon', generation: 2, state: 'complete', model: carbon },
    { id: 'reading-carbon-running', generation: 3, state: 'started', model: carbon },
  ];
  const all = [
    modelPassage('kept', 'reading-sonnet', { proposed: 'Weather' }),
    modelPassage('recoded-to-none', 'reading-sonnet', { codeId: 'code-delay' }),
    modelPassage('undecided', 'reading-sonnet', { codeId: 'code-delay' }),
    modelPassage('removed', 'reading-sonnet', { codeId: 'code-cost' }),
    modelPassage('carbon-1', 'reading-carbon', { codeId: 'code-cost' }),
  ];
  const decisions = [
    decision('kept', { kind: 'set-code', code: { codeId: 'code-delay' } }),
    decision('recoded-to-none', { kind: 'set-code', code: null }),
    decision('removed', { kind: 'exclude' }),
    decision('undecided', null),
  ];
  const under = (lens: typeof sonnet | typeof carbon | null) => {
    const pinned = selectPinnedReading(readings, lens);
    return effectivePassages(all.filter((passage) => passage.readingId === pinned?.id), [personPassage('person-1', null)], decisions, all)
      .map((passage) => passage.id);
  };

  it('pins the newest complete reading, or the newest by the lens\'s model, and none when that model has not read it', () => {
    expect(selectPinnedReading(readings)?.id).toBe('reading-carbon');
    expect(selectPinnedReading(readings, sonnet)?.id).toBe('reading-sonnet');
    expect(selectPinnedReading(readings, { provider: 'openai', model: 'gpt-6.2-astra' })).toBeNull();
    // The same model id served by another provider is another model.
    expect(selectPinnedReading(readings, { provider: 'openrouter', model: 'claude-sonnet-4-6' })).toBeNull();
  });

  it('keeps a suggestion a person kept or recoded under every lens, and drops the ones nobody stands behind', () => {
    // Its own model's lens: every passage of that reading but the removed one.
    expect(under(sonnet)).toEqual(['kept', 'recoded-to-none', 'undecided', 'person-1']);
    // Another model's lens and the latest reading: the two a person decided on stay, with the person's code.
    expect(under(carbon)).toEqual(['carbon-1', 'kept', 'recoded-to-none', 'person-1']);
    expect(under(null)).toEqual(under(carbon));
    const carried = effectivePassages([], [], decisions, all);
    expect(carried).toEqual([
      { id: 'kept', text: 'words', code: { codeId: 'code-delay' }, located: true },
      { id: 'recoded-to-none', text: 'words', code: null, located: true },
    ]);
  });

  it('counts a kept suggestion once when its own reading is the pinned one', () => {
    expect(under(sonnet).filter((id) => id === 'kept')).toHaveLength(1);
  });

  it('reads only the pinned reading when it is not given the other readings\' passages', () => {
    expect(effectivePassages([], [], decisions).map((passage) => passage.id)).toEqual([]);
  });
});

describe('the code-by-interview matrix', () => {
  it('counts distinct interviews per code, keeps proposed labels apart from codebook codes, and lists uncoded passages', () => {
    const matrix = codeMatrix(codebook, [
      { interviewId: 'interview-1', number: 1, passages: [effective('a', { codeId: 'code-delay' }), effective('b', { codeId: 'code-delay' }),
        effective('c', { proposed: 'Delay' })] },
      { interviewId: 'interview-2', number: 2, passages: [effective('d', null), effective('e', { codeId: 'code-removed' })] },
      { interviewId: 'interview-3', number: 3, passages: [effective('f', { codeId: 'code-delay' })] },
    ]);
    expect(matrix).toEqual([
      { code: { codeId: 'code-delay' }, cells: [['a', 'b'], [], ['f']], interviews: 2 },
      { code: { codeId: 'code-cost' }, cells: [[], [], []], interviews: 0 },
      { code: { codeId: 'code-removed' }, cells: [[], ['e'], []], interviews: 1 },
      { code: { proposed: 'Delay' }, cells: [['c'], [], []], interviews: 1 },
      { code: null, cells: [[], ['d'], []], interviews: 1 },
    ]);
  });
});
