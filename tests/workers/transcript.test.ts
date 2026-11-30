// The one projection of a kept interview's stored words, and the positions
// spans and model quotes number in it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_INTERVIEWS_PER_CALL, SEARCH_MATCHES_PER_CALL, transcriptOf } from '../../cloudflare/workspace/transcript';
import { MAX_SEARCH_CHARS } from '../../src/lib/reading/locate';
import { positionsOf } from '../../src/lib/reading/positions';
import { T0, captureStoreEvents } from './fixtures';
import { workspaceStub } from './helpers';
import { OTHER_STUDY, STUDY, inObject, seedInterview, seedRecord, seedV5Interview, seedWorkspace } from './marksFixtures';
import { EDITOR, OUTSIDER } from './peopleFixtures';

beforeEach(seedWorkspace);
afterEach(() => vi.restoreAllMocks());

describe('a kept interview\'s transcript', () => {
  it('is a 6.0 interview\'s turns in order, under the version and language its session ran in', async () => {
    const turns = await seedInterview('session-a', [{ i: 'What did you set aside?' }, { p: 'The weekly report.' }, { i: 'Who knew?' }]);

    const transcript = await inObject((ws) => transcriptOf(ws, 'session-a'));

    expect(transcript).toEqual({ kind: 'turns', revision: 1, language: 'en', turns });
    expect(positionsOf(transcript!)).toEqual([
      { role: 'interviewer', text: 'What did you set aside?' },
      { role: 'participant', text: 'The weekly report.' },
      { role: 'interviewer', text: 'Who knew?' },
    ]);
  });

  it('is a 5.x interview\'s record as it was saved, and a system message keeps its position', async () => {
    const record = await seedV5Interview('session-old', [
      { role: 'ai', content: 'Welcome.' },
      { role: 'system', content: 'The participant resumed.' },
      { role: 'user', content: 'I dropped the report.' },
    ]);

    const transcript = await inObject((ws) => transcriptOf(ws, 'session-old'));

    expect(transcript).toEqual({ kind: 'v5', record });
    expect(positionsOf(transcript!)).toEqual([
      { role: 'interviewer', text: 'Welcome.' },
      { role: 'system', text: 'The participant resumed.' },
      { role: 'participant', text: 'I dropped the report.' },
    ]);
  });

  it('is nothing for an interview that is not kept', async () => {
    expect(await inObject((ws) => transcriptOf(ws, 'session-gone'))).toBeNull();
  });
});

async function search(words: string, afterNumber?: number, actor = EDITOR) {
  const reply = await workspaceStub().searchInterviews({ actor, studyId: STUDY, words, afterNumber });
  if (reply.status !== 'matches') throw new Error(`searchInterviews ${reply.status}`);
  return reply;
}

describe('searching a study\'s interviews for words', () => {

  it('finds the phrase in what both sides said, in either release, whatever its case and spacing, and nowhere else', async () => {
    const answer = 'I LET  it go. Nobody noticed, so I let\nit go again.';
    await seedInterview('session-a', [{ i: 'When did you last let it go?' }, { p: answer }]);
    await seedV5Interview('session-old', [
      { role: 'ai', content: 'Welcome.' },
      { role: 'system', content: 'The participant let it go idle.' },
      { role: 'user', content: 'We never let it go.' },
    ], 2);
    await seedInterview('session-elsewhere', [{ i: 'Hello.' }, { p: 'They let it go.' }], { studyId: OTHER_STUDY });
    const second = answer.indexOf('let\nit go');

    expect(await search('  Let it  go ')).toEqual({
      status: 'matches',
      matches: [
        { number: 1, turn: 1, start: 18, end: 27, excerpt: 'When did you last let it go?' },
        { number: 1, turn: 2, start: 2, end: 12, excerpt: answer },
        { number: 1, turn: 2, start: second, end: second + 9, excerpt: answer },
        { number: 2, turn: 3, start: 9, end: 18, excerpt: 'We never let it go.' },
      ],
    });
    expect(await search('nothing anybody said')).toEqual({ status: 'matches', matches: [] });
    await expect(search('let it go', undefined, OUTSIDER)).rejects.toThrow('searchInterviews not-found');
    expect(await search('   ')).toEqual({ status: 'matches', matches: [] });
    // The words are a string of bounded length.
    expect(await search('x'.repeat(MAX_SEARCH_CHARS))).toEqual({ status: 'matches', matches: [] });
    for (const words of ['x'.repeat(MAX_SEARCH_CHARS + 1), 7, null, ['let', 'it', 'go']]) {
      expect({ words, reply: await workspaceStub().searchInterviews({ actor: EDITOR, studyId: STUDY, words: words as never }) })
        .toEqual({ words, reply: { status: 'invalid' } });
    }
  });

  it('shows the words around a match, cut between characters', async () => {
    const answer = `${'🙂'.repeat(40)} nobody noticed ${'🙂'.repeat(40)}`;
    await seedInterview('session-a', [{ i: 'And then?' }, { p: answer }]);

    // Sixty code units either side would start and end inside an emoji.
    expect(await search('nobody noticed')).toEqual({
      status: 'matches',
      matches: [{ number: 1, turn: 2, start: 81, end: 95, excerpt: answer.slice(20, 156) }],
    });
  });

  it('reads a bounded number of interviews a call, and says where the next call starts', async () => {
    for (let number = 1; number <= SEARCH_INTERVIEWS_PER_CALL + 1; number += 1) {
      await seedInterview(`session-${number}`, [{ p: 'A quiet week.' }], { number });
    }

    const first = await search('quiet');
    expect(first.matches.map((match) => match.number)).toEqual(Array.from({ length: SEARCH_INTERVIEWS_PER_CALL }, (_, index) => index + 1));
    expect(first.next).toBe(SEARCH_INTERVIEWS_PER_CALL);
    expect(await search('quiet', first.next)).toEqual({
      status: 'matches',
      matches: [{ number: SEARCH_INTERVIEWS_PER_CALL + 1, turn: 1, start: 2, end: 7, excerpt: 'A quiet week.' }],
    });
  });

  it('ends a call with the interview that fills it, never part of the way through one', async () => {
    await seedInterview('session-a', [{ p: 'no '.repeat(SEARCH_MATCHES_PER_CALL + 5) }]);
    await seedInterview('session-b', [{ p: 'no.' }], { number: 2 });

    const first = await search('no');
    expect(first.matches).toHaveLength(SEARCH_MATCHES_PER_CALL + 5);
    expect(first.next).toBe(1);
    expect((await search('no', 1)).matches).toEqual([{ number: 2, turn: 1, start: 0, end: 2, excerpt: 'no.' }]);
  });
});

describe('a 5.x record that cannot be read', () => {
  it('is told apart from no interview, takes no passage, and never fails the search of the rest of its study', async () => {
    await seedInterview('session-a', [{ i: 'And then?' }, { p: 'We let it go.' }]);
    await seedRecord('session-torn', '{"id":"session-torn","transcript":[{"role":"user","content":"We let it', 2);
    // Parses, but is not the record 5.x wrote: the one message that is a message is still read, in its place.
    await seedRecord('session-partial', JSON.stringify({
      transcript: [
        7,
        { role: 'user', content: 'They let it go.' },
        { role: 'user' },
        { role: ['user'], content: 'We let it go.' },
        { role: { toString: 1 }, content: 'We let it go.' },
      ],
    }), 3);
    await seedV5Interview('session-old', [{ role: 'user', content: 'I let it go too.' }], 4);
    const events = captureStoreEvents();

    expect(await inObject((ws) => transcriptOf(ws, 'session-torn'))).toEqual({ kind: 'unreadable' });
    expect(events()).toEqual([expect.objectContaining({ reason: 'corrupt-record', operation: 'transcriptOf' })]);
    expect(await workspaceStub().addPassage({ actor: EDITOR, interviewId: 'session-torn', span: { turn: 1, start: 0, end: 2 }, code: null, now: T0 }))
      .toEqual({ status: 'bad-span' });

    const partial = await inObject((ws) => transcriptOf(ws, 'session-partial'));
    expect(positionsOf(partial!)).toEqual([
      { role: 'system', text: '' },
      { role: 'participant', text: 'They let it go.' },
      { role: 'system', text: '' },
      { role: 'system', text: '' },
      { role: 'system', text: '' },
    ]);

    expect((await search('let it go')).matches.map(({ number, turn }) => ({ number, turn })))
      .toEqual([{ number: 1, turn: 2 }, { number: 3, turn: 2 }, { number: 4, turn: 1 }]);
  });
});
