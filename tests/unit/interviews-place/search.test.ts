import { describe, expect, it } from 'vitest';
import { searchInterviews, searchesWords } from '@/components/interviews/search';
import type { InterviewListItem, SearchMatch } from '@/lib/storage/methods';

const interview = (number: number, id: string): InterviewListItem => ({
  id, studyId: 'study', number, completedAt: number * 1000,
  ended: { sessionDigest: `digest-${number}`, how: 'concluded', at: number * 1000 },
});

const INTERVIEWS = [
  interview(3, 'session-3f9a2c1e-0000-4000-8000-000000000003'),
  interview(4, 'session-77aa01bc-0000-4000-8000-000000000004'),
  // The same first eight characters as interview 3: one reference, two interviews.
  interview(12, 'session-3f9a2c1e-9999-4999-8999-000000000012'),
];

/** A match as the store replies with it. */
const said = (number: number, turn: number, found: string): SearchMatch => ({
  number, turn, role: 'participant', start: 3, end: 3 + found.length,
  excerpt: { before: 'My ', found, after: ' showed me.', cutBefore: false, cutAfter: false },
});

describe('searching interviews', () => {
  it('finds an interview by its number, with or without the word', () => {
    expect(searchInterviews('12', INTERVIEWS, null).map((match) => match.interview.number)).toEqual([12]);
    expect(searchInterviews('Interview 4', INTERVIEWS, null).map((match) => match.interview.number)).toEqual([4]);
    expect(searchInterviews('5', INTERVIEWS, null)).toEqual([]);
  });

  it('shows every interview a reference belongs to and picks none', () => {
    const matches = searchInterviews('3F9A2C1E', INTERVIEWS, null);
    expect(matches.map((match) => match.interview.number)).toEqual([12, 3]);
    expect(matches.every((match) => match.reference === '3f9a2c1e')).toBe(true);
  });

  it('shows the interviews the store found the words in, newest first, with how often they were said', () => {
    const found = [said(4, 2, 'colleague'), said(4, 2, 'colleague'), said(4, 6, 'Colleague'), said(4, 8, 'colleague'), said(12, 1, 'COLLEAGUE')];
    const matches = searchInterviews('colleague', INTERVIEWS, found);
    expect(matches.map((match) => match.interview.number)).toEqual([12, 4]);
    // The store's excerpt is shown as it came: nothing here cuts it again.
    expect(matches[0].said).toEqual([found[4]]);
    expect(matches[1].said).toEqual(found.slice(0, 3));
    expect(matches[1].timesSaid).toBe(4);
  });

  it('shows one interview once when it matches by number, by reference and by words', () => {
    const [match] = searchInterviews('3f9a', [INTERVIEWS[0]], [said(3, 2, '3f9a')]);
    expect(match).toEqual(expect.objectContaining({ byNumber: false, reference: '3f9a2c1e', timesSaid: 1 }));
  });

  it('searches words for anything but a bare number', () => {
    expect(searchesWords('colleague')).toBe(true);
    expect(searchesWords('同事')).toBe(true);
    expect(searchesWords('12')).toBe(false);
    expect(searchesWords(' ')).toBe(false);
  });
});
