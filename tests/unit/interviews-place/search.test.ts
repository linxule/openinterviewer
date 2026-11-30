import { describe, expect, it } from 'vitest';
import { excerptOf, searchInterviews, searchesWords, type Said } from '@/components/interviews/search';
import type { InterviewListItem } from '@/lib/storage/methods';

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

/** A match as the store replies with it: offsets in the turn, sixty code units of the turn on each side. */
function said(number: number, turn: number, text: string, words: string, occurrence = 1): Said {
  let start = -1;
  for (let count = 0; count < occurrence; count += 1) start = text.toLowerCase().indexOf(words.toLowerCase(), start + 1);
  const end = start + words.length;
  return { number, turn, start, end, excerpt: text.slice(Math.max(0, start - 60), end + 60) };
}

const LONG = 'We were doing unseen poetry. I asked it for three readings of the same poem so the class could argue with them. One of the readings was just wrong: it had the speaker as the mother when it’s clearly the daughter.';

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
    const answer = 'My colleague showed me. A colleague again, and a colleague a third time, and my colleague once more.';
    const found = [
      said(4, 2, answer, 'colleague', 1), said(4, 2, answer, 'colleague', 2), said(4, 2, answer, 'colleague', 3), said(4, 2, answer, 'colleague', 4),
      said(12, 1, 'I asked a COLLEAGUE.', 'colleague'),
    ];
    const matches = searchInterviews('colleague', INTERVIEWS, found);
    expect(matches.map((match) => match.interview.number)).toEqual([12, 4]);
    expect(matches[0].words).toEqual([{ turn: 1, before: 'I asked a ', hit: 'COLLEAGUE', after: '.' }]);
    expect(matches[1].words).toHaveLength(3);
    expect(matches[1].timesSaid).toBe(4);
  });

  it('cuts the store’s excerpt at the found words, wherever in the turn they are', () => {
    expect(excerptOf(said(1, 2, LONG, 'unseen poetry'), 'unseen poetry')).toEqual({
      turn: 2, before: 'We were doing ', hit: 'unseen poetry', after: '. I asked it for three readings of the same poem so the …',
    });
    // Far into the turn, the excerpt starts mid-word: the broken word gives way to an ellipsis.
    expect(excerptOf(said(1, 2, LONG, 'just wrong'), 'just  WRONG')).toEqual({
      turn: 2, before: '… the class could argue with them. One of the readings was ', hit: 'just wrong', after: ': it had the speaker as the mother when it’s clearly the …',
    });
    // The phrase said twice within one excerpt: each match is its own occurrence.
    const twice = `${'x '.repeat(40)}not sure, really not sure at all`;
    expect(excerptOf(said(1, 2, twice, 'not sure', 2), 'not sure').before.endsWith('not sure, really ')).toBe(true);
    // A script written without spaces is cut where the store cut it.
    const unspaced = '是我同事星期五下午给我演示的。她先把评分标准输进去，再让它批改作业。';
    expect(excerptOf(said(1, 4, unspaced, '评分标准'), '评分标准')).toEqual({ turn: 4, before: '是我同事星期五下午给我演示的。她先把', hit: '评分标准', after: '输进去，再让它批改作业。' });
  });

  it('searches words for anything but a bare number', () => {
    expect(searchesWords('colleague')).toBe(true);
    expect(searchesWords('同事')).toBe(true);
    expect(searchesWords('12')).toBe(false);
    expect(searchesWords(' ')).toBe(false);
  });
});
