import { describe, expect, it } from 'vitest';
import { segments, shownPassages } from '@/components/passages/shown';
import type { Passage, ResearcherDecision } from '@/lib/reading/types';
import { ANA, BEN, CODEBOOK, PEOPLE } from '@/app/dev/interviews/fixtures';

const TEXT = 'My colleague showed me on a Friday afternoon.';
const span = (words: string) => ({ turn: 2, start: TEXT.indexOf(words), end: TEXT.indexOf(words) + words.length });
const model = (id: string, words: string): Passage => ({
  id, interviewId: 'i', text: words, source: 'reading', readingId: 'reading-2', span: span(words), code: { proposed: 'Collegial route' }, modelReason: '',
});
const person = (id: string, words: string): Passage => ({
  id, interviewId: 'i', text: words, source: 'person', by: ANA.id, span: span(words), code: { codeId: 'code-trust' },
});
const drawn = (passages: Passage[], decisions: ResearcherDecision[] = []) =>
  segments(TEXT, 2, shownPassages({ passages, decisions }, 'reading-2', PEOPLE, CODEBOOK))
    .map((segment) => [TEXT.slice(segment.start, segment.end), segment.shown?.passage.id ?? null]);

describe('the marks drawn under one answer', () => {
  it('draw the person’s mark where a person and the model marked the same words', () => {
    expect(drawn([model('m', 'colleague showed me on a'), person('p', 'showed')])).toEqual([
      ['My ', null], ['colleague ', 'm'], ['showed', 'p'], [' me on a', 'm'], [' Friday afternoon.', null],
    ]);
  });

  it('draw nothing for a removed suggestion, and still draw another suggestion on the same words', () => {
    const removed: ResearcherDecision = { version: 1, by: BEN.id, at: 1, target: { kind: 'passage', passageId: 'm' }, change: { kind: 'exclude' } };
    expect(drawn([model('m', 'colleague showed'), model('n', 'showed me on a')], [removed])).toEqual([
      ['My colleague ', null], ['showed me on a', 'n'], [' Friday afternoon.', null],
    ]);
  });

  it('show each person’s passage once and only the open reading’s suggestions', () => {
    const other = { ...model('old', 'My'), readingId: 'reading-1' };
    const shown = shownPassages({ passages: [model('m', 'colleague'), other, person('p', 'showed')], decisions: [] }, 'reading-2', PEOPLE, CODEBOOK);
    expect(shown.map((entry) => entry.passage.id)).toEqual(['m', 'p']);
    expect(shown[1].by).toEqual({ kind: 'person', name: 'Ana Silva' });
  });

  it('say who changed or removed someone else’s mark, and who had marked it', () => {
    const recoded: ResearcherDecision = { version: 1, by: BEN.id, at: 1, target: { kind: 'passage', passageId: 'p' }, change: { kind: 'set-code', code: { codeId: 'code-time' } } };
    const [shown] = shownPassages({ passages: [person('p', 'showed')], decisions: [recoded] }, null, PEOPLE, CODEBOOK);
    expect(shown.by).toEqual({ kind: 'model', decision: { kind: 'changed', name: 'Ben Okafor' } });
    expect(shown.markedBy).toBe('Ana Silva');
    expect(shown.code).toEqual({ codeId: 'code-time' });
  });
});
