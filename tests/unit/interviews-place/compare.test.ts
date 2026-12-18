import { describe, expect, it } from 'vitest';
import { compareReadings } from '@/components/passages/compare';
import type { Passage, Span } from '@/lib/reading/types';

const passage = (id: string, readingId: string, span: Span | null): Passage => ({
  id, interviewId: 'interview-1', readingId, source: 'reading', text: id, span, code: null, modelReason: 'Because.',
});
const at = (turn: number, start: number, end: number): Span => ({ turn, start, end });
const ids = (list: readonly { id: string }[]) => list.map((entry) => entry.id);

describe('two readings compared', () => {
  it('pairs passages that share words of one answer and leaves the rest to the reading that marked them', () => {
    const { both, onlyFirst, onlySecond } = compareReadings([
      passage('a-1', 'a', at(2, 0, 20)),
      passage('b-1', 'b', at(2, 10, 30)),
      passage('a-2', 'a', at(4, 5, 15)),
      passage('b-2', 'b', at(6, 0, 9)),
    ], 'a', 'b');
    expect(both.map((entry) => [entry.first.id, ids(entry.second)])).toEqual([['a-1', ['b-1']]]);
    expect(ids(onlyFirst)).toEqual(['a-2']);
    expect(ids(onlySecond)).toEqual(['b-2']);
  });

  it('does not pair words that only touch, or the same offsets in another answer', () => {
    const { both, onlyFirst, onlySecond } = compareReadings([
      passage('a-1', 'a', at(2, 0, 10)),
      passage('b-1', 'b', at(2, 10, 20)),
      passage('a-2', 'a', at(3, 0, 10)),
      passage('b-2', 'b', at(4, 0, 10)),
    ], 'a', 'b');
    expect(both).toEqual([]);
    expect(ids(onlyFirst)).toEqual(['a-1', 'a-2']);
    expect(ids(onlySecond)).toEqual(['b-1', 'b-2']);
  });

  it('counts a passage once when it overlaps several, and ignores quotes with no place and readings it was not asked about', () => {
    const { both, onlyFirst, onlySecond } = compareReadings([
      passage('a-1', 'a', at(2, 0, 50)),
      passage('b-1', 'b', at(2, 5, 10)),
      passage('b-2', 'b', at(2, 20, 30)),
      passage('a-lost', 'a', null),
      passage('b-lost', 'b', null),
      passage('c-1', 'c', at(2, 0, 50)),
    ], 'a', 'b');
    expect(both.map((entry) => [entry.first.id, ids(entry.second)])).toEqual([['a-1', ['b-1', 'b-2']]]);
    expect(onlyFirst).toEqual([]);
    expect(onlySecond).toEqual([]);
  });
});
