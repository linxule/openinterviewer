// A person's passages and the decisions on passages and patterns, against the
// real WorkspaceStore SQLite and its real authorization.
import { beforeEach, describe, expect, it } from 'vitest';
import { positionsOf, transcriptOf } from '../../cloudflare/workspace/transcript';
import { locateQuote } from '../../src/lib/reading/locate';
import { targetKey, type Passage, type Span } from '../../src/lib/reading/types';
import { T0, count, mutationSeq, sql } from './fixtures';
import { workspaceStub } from './helpers';
import { CODE, OTHER_CODE, OTHER_STUDY, STUDY, decide, inObject, seedComparison, seedInterview, seedV5Interview, seedWorkspace } from './marksFixtures';
import { EDITOR, OUTSIDER, OWNER, READER, asPerson, idOf } from './peopleFixtures';

const ANSWER = 'I let it go. Then I let it go again, and nobody noticed 🙂.';
const INTERVIEW = 'session-a';

beforeEach(async () => {
  await seedWorkspace();
  await seedInterview(INTERVIEW, [{ i: 'What do you set aside first?' }, { p: ANSWER }, { i: 'And after that?' }, { p: 'The weekly report.' }]);
});

const spanOf = (phrase: string, start = ANSWER.indexOf(phrase)) => ({ turn: 2, start, end: start + phrase.length });

function mark(span: Span, code: { codeId: string } | null = null, interviewId = INTERVIEW, actor = EDITOR) {
  return workspaceStub().addPassage({ actor, interviewId, span, code, now: T0 });
}

async function marked(phrase: string): Promise<Passage> {
  const reply = await mark(spanOf(phrase));
  if (reply.status !== 'added') throw new Error(`addPassage ${reply.status}`);
  return reply.passage;
}

describe('marking a passage', () => {
  it('keeps part of an answer on an interview no model has read, in the transcript\'s own words at the chosen offsets', async () => {
    const span = spanOf('nobody noticed');
    const before = await mutationSeq();

    const reply = await mark(span);

    expect(reply).toEqual({
      status: 'added',
      passage: { id: expect.any(String), interviewId: INTERVIEW, text: 'nobody noticed', source: 'person', by: idOf(EDITOR), span, code: null },
    });
    expect(await sql('SELECT * FROM passages')).toEqual([{
      id: (reply as { passage: Passage }).passage.id, interview_id: INTERVIEW, reading_id: null, added_by: idOf(EDITOR),
      span_turn: 2, span_start: span.start, span_end: span.end, text: 'nobody noticed', code_id: null, code_proposed: null, model_reason: null,
    }]);
    expect(await count('readings')).toBe(0);
    expect(await mutationSeq()).toBe(before + 1);
    // A span and a model's quote number the same positions.
    const positions = positionsOf((await inObject((ws) => transcriptOf(ws, INTERVIEW)))!);
    expect(locateQuote(positions, 2, 'nobody noticed')).toEqual(span);
  });

  it('lands a repeated phrase on the occurrence the person chose', async () => {
    const second = spanOf('let it go', ANSWER.lastIndexOf('let it go'));
    expect(second.start).not.toBe(ANSWER.indexOf('let it go'));

    const reply = await mark(second);

    expect(reply).toMatchObject({ status: 'added', passage: { text: 'let it go', span: second } });
    // The rule for a model's quote could not have placed it.
    const positions = positionsOf((await inObject((ws) => transcriptOf(ws, INTERVIEW)))!);
    expect(locateQuote(positions, 2, 'let it go')).toBeNull();
  });

  it('takes a passage on a 5.x transcript, counting its system positions', async () => {
    await seedV5Interview('session-old', [
      { role: 'ai', content: 'Welcome.' },
      { role: 'system', content: 'I dropped the report.' },
      { role: 'user', content: 'I dropped the report.' },
    ], 2);

    expect(await mark({ turn: 3, start: 2, end: 9 }, null, 'session-old'))
      .toMatchObject({ status: 'added', passage: { interviewId: 'session-old', text: 'dropped', span: { turn: 3, start: 2, end: 9 } } });
    expect(await mark({ turn: 2, start: 2, end: 9 }, null, 'session-old')).toEqual({ status: 'bad-span' });
  });

  it('refuses a span that is not a stretch of one participant answer, and counts an emoji as its two code units', async () => {
    const emoji = ANSWER.indexOf('🙂');
    for (const span of [
      { turn: 1, start: 0, end: 4 },                        // the interviewer's words
      { turn: 9, start: 0, end: 4 },                        // no such position
      { turn: 2, start: 5, end: 5 },                        // nothing chosen
      { turn: 2, start: 5, end: ANSWER.length + 1 },        // past the end
      { turn: 2, start: 0.5, end: 4 },
      { turn: 2, start: emoji - 8, end: emoji + 1 },        // half of the emoji
    ]) {
      expect({ span, reply: await mark(span) }).toEqual({ span, reply: { status: 'bad-span' } });
    }
    expect(await count('passages')).toBe(0);

    expect(await mark({ turn: 2, start: emoji - 8, end: emoji + 2 })).toMatchObject({ status: 'added', passage: { text: 'noticed 🙂' } });
  });

  it('is for people who can edit, on an interview that is kept', async () => {
    expect(await mark(spanOf('nobody noticed'), null, INTERVIEW, READER)).toEqual({ status: 'forbidden' });
    expect(await mark(spanOf('nobody noticed'), null, INTERVIEW, OUTSIDER)).toEqual({ status: 'not-found' });
    expect(await mark(spanOf('nobody noticed'), null, 'session-gone')).toEqual({ status: 'not-found' });
    expect(await count('passages')).toBe(0);
  });

  it('codes a passage only from its own study\'s codebook, whoever asks', async () => {
    await seedInterview('session-other', [{ i: 'And you?' }, { p: 'I stay late and finish it.' }], { studyId: OTHER_STUDY });
    const theirs = { turn: 2, start: 2, end: 11 };

    expect(await mark(spanOf('nobody noticed'), { codeId: CODE.id })).toMatchObject({ status: 'added', passage: { code: { codeId: CODE.id } } });
    // An editor of both projects cannot carry a code across them.
    expect(await mark(spanOf('nobody noticed'), { codeId: OTHER_CODE.id })).toEqual({ status: 'not-found' });
    // Someone outside this project cannot reach its codebook through their own interview.
    expect(await mark(theirs, { codeId: CODE.id }, 'session-other', OUTSIDER)).toEqual({ status: 'not-found' });
    expect(await mark(theirs, { codeId: OTHER_CODE.id }, 'session-other', OUTSIDER)).toMatchObject({ status: 'added', passage: { text: 'stay late' } });
    expect(await sql('SELECT code_id FROM passages ORDER BY code_id')).toEqual([{ code_id: CODE.id }, { code_id: OTHER_CODE.id }]);
  });
});

describe('a decision', () => {
  it('is compare-and-set between people, tells the loser who changed it, and never changes the passage', async () => {
    const passage = await marked('nobody noticed');
    const stored = await sql('SELECT * FROM passages');
    const target = { kind: 'passage', passageId: passage.id } as const;
    const coded = { kind: 'set-code', code: { codeId: CODE.id } } as const;
    const before = await mutationSeq();

    expect(await decide({ actor: EDITOR, target, change: coded, expectedVersion: 0, now: T0 + 1 })).toEqual({ status: 'saved', version: 1 });
    expect(await decide({ actor: OWNER, target, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 + 2 })).toEqual({
      status: 'conflict',
      current: { version: 1, by: idOf(EDITOR), at: T0 + 1, target, change: coded },
      people: [asPerson(EDITOR)],
    });
    expect(await mutationSeq()).toBe(before + 1);
    expect(await decide({ actor: OWNER, target, change: { kind: 'exclude' }, expectedVersion: 1, now: T0 + 3 })).toEqual({ status: 'saved', version: 2 });
    // A null change withdraws the decision; its row stays as the version to compare.
    expect(await decide({ actor: EDITOR, target, change: null, expectedVersion: 2, now: T0 + 4 })).toEqual({ status: 'saved', version: 3 });

    expect(await sql('SELECT * FROM researcher_decisions')).toEqual([{
      target_key: targetKey(target), target_json: JSON.stringify(target), change_json: null, version: 3, author_id: idOf(EDITOR), at: T0 + 4,
    }]);
    expect(await sql('SELECT * FROM passages')).toEqual(stored);
  });

  it('stores nothing for a passage that is not there, a version nobody made, or a change a passage does not take', async () => {
    const passage = await marked('nobody noticed');
    const target = { kind: 'passage', passageId: passage.id } as const;

    expect(await decide({ actor: EDITOR, target: { kind: 'passage', passageId: 'passage-gone' }, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 }))
      .toEqual({ status: 'not-found' });
    expect(await decide({ actor: EDITOR, target, change: { kind: 'exclude' }, expectedVersion: 2, now: T0 })).toEqual({ status: 'not-found' });
    expect(await decide({ actor: EDITOR, target, change: { kind: 'accept' } as never, expectedVersion: 0, now: T0 })).toEqual({ status: 'invalid' });
    expect(await decide({ actor: READER, target, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 })).toEqual({ status: 'forbidden' });
    expect(await count('researcher_decisions')).toBe(0);
  });

  it('on a pattern of a comparison is the same compare-and-set', async () => {
    await seedComparison('comparison-1', STUDY, 'pattern-1');
    const target = { kind: 'pattern', crossCaseId: 'comparison-1', patternId: 'pattern-1' } as const;
    const reworded = { kind: 'edit', text: 'People set work aside quietly.' } as const;

    expect(await decide({ actor: EDITOR, target, change: reworded, expectedVersion: 0, now: T0 + 1 })).toEqual({ status: 'saved', version: 1 });
    expect(await decide({ actor: OWNER, target, change: { kind: 'accept' }, expectedVersion: 0, now: T0 + 2 })).toEqual({
      status: 'conflict',
      current: { version: 1, by: idOf(EDITOR), at: T0 + 1, target, change: reworded },
      people: [asPerson(EDITOR)],
    });
    expect(await decide({ actor: OWNER, target: { ...target, patternId: 'pattern-9' }, change: { kind: 'accept' }, expectedVersion: 0, now: T0 + 2 }))
      .toEqual({ status: 'not-found' });
  });

  it('reaches nothing in a project its person is not in, by a code or a pattern paired with what is theirs', async () => {
    await seedInterview('session-other', [{ i: 'And you?' }, { p: 'I stay late and finish it.' }], { studyId: OTHER_STUDY });
    const theirs = await mark({ turn: 2, start: 2, end: 11 }, null, 'session-other', OUTSIDER);
    if (theirs.status !== 'added') throw new Error(`addPassage ${theirs.status}`);
    await seedComparison('comparison-1', STUDY, 'pattern-night');
    await seedComparison('comparison-other', OTHER_STUDY, 'pattern-other');

    expect(await decide({
      actor: OUTSIDER, target: { kind: 'passage', passageId: theirs.passage.id }, change: { kind: 'set-code', code: { codeId: CODE.id } }, expectedVersion: 0, now: T0,
    })).toEqual({ status: 'not-found' });
    expect(await decide({
      actor: OUTSIDER, target: { kind: 'pattern', crossCaseId: 'comparison-other', patternId: 'pattern-night' }, change: { kind: 'exclude' }, expectedVersion: 0, now: T0,
    })).toEqual({ status: 'not-found' });
    expect(await count('researcher_decisions')).toBe(0);
  });
});
