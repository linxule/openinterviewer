// A person's passages and the decisions on passages and patterns, against the
// real WorkspaceStore SQLite.
import { beforeEach, describe, expect, it } from 'vitest';
import { addPassage, setDecision } from '../../cloudflare/workspace/passages';
import { positionsOf, transcriptOf } from '../../cloudflare/workspace/transcript';
import { locateQuote } from '../../src/lib/reading/locate';
import { targetKey, type CrossCaseReading, type Passage } from '../../src/lib/reading/types';
import { T0, count, mutationSeq, sql } from './fixtures';
import { ADA, BEN, personFor } from '../fixtures/workerRuntime';
import { CODE, STUDY, act, inObject, seedInterview, seedV5Interview, seedWorkspace } from './marksFixtures';

const ANSWER = 'I let it go. Then I let it go again, and nobody noticed 🙂.';
const INTERVIEW = 'session-a';

beforeEach(async () => {
  await seedWorkspace();
  await seedInterview(INTERVIEW, [{ i: 'What do you set aside first?' }, { p: ANSWER }, { i: 'And after that?' }, { p: 'The weekly report.' }]);
});

const spanOf = (phrase: string, start = ANSWER.indexOf(phrase)) => ({ turn: 2, start, end: start + phrase.length });

async function mark(span: { turn: number; start: number; end: number }, code: { codeId: string } | null = null, interviewId = INTERVIEW) {
  return act(addPassage, { actor: ADA, interviewId, span, code, now: T0 });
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
      passage: { id: expect.any(String), interviewId: INTERVIEW, text: 'nobody noticed', source: 'person', by: personFor(ADA).id, span, code: null },
    });
    expect(await sql('SELECT * FROM passages')).toEqual([{
      id: (reply as { passage: Passage }).passage.id, interview_id: INTERVIEW, reading_id: null, added_by: personFor(ADA).id,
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

  it('codes a passage only from the study\'s codebook, and finds nothing on an interview that is not kept', async () => {
    expect(await mark(spanOf('nobody noticed'), { codeId: CODE.id })).toMatchObject({ status: 'added', passage: { code: { codeId: CODE.id } } });
    expect(await mark(spanOf('nobody noticed'), { codeId: 'code-of-another-study' })).toEqual({ status: 'not-found' });
    expect(await mark(spanOf('nobody noticed'), null, 'session-gone')).toEqual({ status: 'not-found' });
    expect(await sql('SELECT code_id FROM passages')).toEqual([{ code_id: CODE.id }]);
  });
});

describe('a decision', () => {
  it('is compare-and-set between people, tells the loser who changed it, and never changes the passage', async () => {
    const passage = await marked('nobody noticed');
    const stored = await sql('SELECT * FROM passages');
    const target = { kind: 'passage', passageId: passage.id } as const;
    const coded = { kind: 'set-code', code: { codeId: CODE.id } } as const;
    const before = await mutationSeq();

    expect(await act(setDecision, { actor: ADA, target, change: coded, expectedVersion: 0, now: T0 + 1 })).toEqual({ status: 'saved', version: 1 });
    expect(await act(setDecision, { actor: BEN, target, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 + 2 })).toEqual({
      status: 'conflict',
      current: { version: 1, by: personFor(ADA).id, at: T0 + 1, target, change: coded },
      people: [personFor(ADA)],
    });
    expect(await mutationSeq()).toBe(before + 1);
    expect(await act(setDecision, { actor: BEN, target, change: { kind: 'exclude' }, expectedVersion: 1, now: T0 + 3 })).toEqual({ status: 'saved', version: 2 });
    // A null change withdraws the decision; its row stays as the version to compare.
    expect(await act(setDecision, { actor: ADA, target, change: null, expectedVersion: 2, now: T0 + 4 })).toEqual({ status: 'saved', version: 3 });

    expect(await sql('SELECT * FROM researcher_decisions')).toEqual([{
      target_key: targetKey(target), target_json: JSON.stringify(target), change_json: null, version: 3, author_id: personFor(ADA).id, at: T0 + 4,
    }]);
    expect(await sql('SELECT * FROM passages')).toEqual(stored);
  });

  it('stores nothing for a passage that is not there, a code outside the codebook, a version nobody made, or a change a passage does not take', async () => {
    const passage = await marked('nobody noticed');
    const target = { kind: 'passage', passageId: passage.id } as const;

    expect(await act(setDecision, { actor: ADA, target: { kind: 'passage', passageId: 'passage-gone' }, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 }))
      .toEqual({ status: 'not-found' });
    expect(await act(setDecision, { actor: ADA, target, change: { kind: 'set-code', code: { codeId: 'code-of-another-study' } }, expectedVersion: 0, now: T0 }))
      .toEqual({ status: 'not-found' });
    expect(await act(setDecision, { actor: ADA, target, change: { kind: 'exclude' }, expectedVersion: 2, now: T0 })).toEqual({ status: 'not-found' });
    expect(await act(setDecision, { actor: ADA, target, change: { kind: 'accept' } as never, expectedVersion: 0, now: T0 })).toEqual({ status: 'unavailable' });
    expect(await count('researcher_decisions')).toBe(0);
  });

  it('on a pattern of a comparison is the same compare-and-set', async () => {
    const reading: CrossCaseReading = {
      id: 'comparison-1', studyId: STUDY, runId: 'run-1',
      patterns: [{ id: 'pattern-1', heading: 'Quiet dropping', centralIdea: 'Work is set aside without telling anyone.', supporting: [], challenging: [] }],
      divergences: [], limitations: [],
    };
    await sql('INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES (?, ?, ?, ?)', reading.id, STUDY, reading.runId, JSON.stringify(reading));
    const target = { kind: 'pattern', crossCaseId: reading.id, patternId: 'pattern-1' } as const;
    const reworded = { kind: 'edit', text: 'People set work aside quietly.' } as const;

    expect(await act(setDecision, { actor: ADA, target, change: reworded, expectedVersion: 0, now: T0 + 1 })).toEqual({ status: 'saved', version: 1 });
    expect(await act(setDecision, { actor: BEN, target, change: { kind: 'accept' }, expectedVersion: 0, now: T0 + 2 })).toEqual({
      status: 'conflict',
      current: { version: 1, by: personFor(ADA).id, at: T0 + 1, target, change: reworded },
      people: [personFor(ADA)],
    });
    expect(await act(setDecision, { actor: BEN, target: { ...target, patternId: 'pattern-9' }, change: { kind: 'accept' }, expectedVersion: 0, now: T0 + 2 }))
      .toEqual({ status: 'not-found' });
  });
});
