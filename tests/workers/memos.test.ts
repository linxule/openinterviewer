// Memos, and what deleting an interview removes, against the real
// WorkspaceStore SQLite.
import { beforeEach, describe, expect, it } from 'vitest';
import { addMemo, deleteInterviewMarks, deleteMemo, editMemo, listMemos } from '../../cloudflare/workspace/memos';
import { addPassage, setDecision } from '../../cloudflare/workspace/passages';
import { MAX_MEMO_CHARS, type CrossCaseReading, type Memo, type MemoTarget } from '../../src/lib/reading/types';
import type { Actor } from '../../src/lib/people/types';
import { T0, mutationSeq, sql } from './fixtures';
import { ADA, BEN, personFor } from '../fixtures/workerRuntime';
import { CODE, STUDY, act, inObject, seedInterview, seedStudy, seedWorkspace } from './marksFixtures';

type PersonActor = Extract<Actor, { kind: 'person' }>;

beforeEach(async () => {
  await seedWorkspace();
  await seedInterview('session-a', [{ i: 'What do you set aside first?' }, { p: 'The weekly report, and nobody noticed.' }]);
});

async function passageOn(interviewId: string): Promise<string> {
  const reply = await act(addPassage, { actor: ADA, interviewId, span: { turn: 2, start: 4, end: 17 }, code: null, now: T0 });
  if (reply.status !== 'added') throw new Error(`addPassage ${reply.status}`);
  return reply.passage.id;
}

async function memo(actor: PersonActor, target: MemoTarget, text: string, now = T0): Promise<Memo> {
  const reply = await act(addMemo, { actor, studyId: STUDY, target, text, now });
  if (reply.status !== 'added') throw new Error(`addMemo ${reply.status}`);
  return reply.memo;
}

const list = (target: MemoTarget) => act(listMemos, { actor: ADA, studyId: STUDY, target });

describe('memos', () => {
  it('keeps two people\'s memos on one passage, oldest first, with their authors', async () => {
    const target = { kind: 'passage', passageId: await passageOn('session-a') } as const;
    const before = await mutationSeq();

    const first = await act(addMemo, { actor: ADA, studyId: STUDY, target, text: 'She laughs here.', now: T0 + 1 });
    const second = await memo(BEN, target, 'Compare with interview 4.', T0 + 2);

    expect(first).toEqual({
      status: 'added',
      memo: { id: expect.any(String), studyId: STUDY, target, by: personFor(ADA).id, at: T0 + 1, editedAt: null, text: 'She laughs here.' },
    });
    expect(await mutationSeq()).toBe(before + 2);
    expect(await list(target)).toEqual({
      status: 'memos',
      memos: [(first as { memo: Memo }).memo, second],
      people: [personFor(ADA), personFor(BEN)],
    });
  });

  it('lists an interview\'s memos with those on its passages in one read, and no other interview\'s', async () => {
    await seedInterview('session-b', [{ i: 'What do you set aside first?' }, { p: 'Nothing, I stay late and finish it.' }], { number: 2 });
    const interview = { kind: 'interview', interviewId: 'session-a' } as const;
    const onPassage = await memo(BEN, { kind: 'passage', passageId: await passageOn('session-a') }, 'On a passage of it.', T0 + 1);
    const onInterview = await memo(ADA, interview, 'On the interview.', T0 + 2);
    await memo(ADA, { kind: 'passage', passageId: await passageOn('session-b') }, 'On another interview\'s passage.', T0 + 3);
    await memo(ADA, { kind: 'study' }, 'On the study.', T0 + 4);

    expect(await act(listMemos, { actor: ADA, studyId: STUDY, target: interview, withPassages: true }))
      .toEqual({ status: 'memos', memos: [onPassage, onInterview], people: [personFor(ADA), personFor(BEN)] });
    expect(await list(interview)).toEqual({ status: 'memos', memos: [onInterview], people: [personFor(ADA)] });
  });

  it('lets only its author edit or delete a memo', async () => {
    const written = await memo(ADA, { kind: 'study' }, 'First thoughts.', T0 + 1);

    expect(await act(editMemo, { actor: BEN, memoId: written.id, text: 'Mine now.', expectedAt: written.at, now: T0 + 2 })).toEqual({ status: 'not-yours' });
    expect(await act(deleteMemo, { actor: BEN, memoId: written.id })).toEqual({ status: 'not-yours' });
    expect((await list({ kind: 'study' }) as { memos: Memo[] }).memos).toEqual([written]);

    // Saved in the millisecond it was written: the edit time still moves forward, so a stale tab is told.
    const edited = { ...written, text: 'Second thoughts.', editedAt: written.at + 1 };
    expect(await act(editMemo, { actor: ADA, memoId: written.id, text: 'Second thoughts.', expectedAt: written.at, now: written.at }))
      .toEqual({ status: 'saved', memo: edited });
    // Another tab of hers still shows the memo as first written.
    expect(await act(editMemo, { actor: ADA, memoId: written.id, text: 'Third thoughts.', expectedAt: written.at, now: T0 + 4 }))
      .toEqual({ status: 'conflict', current: edited });

    expect(await act(deleteMemo, { actor: ADA, memoId: written.id })).toEqual({ status: 'deleted' });
    expect(await act(deleteMemo, { actor: ADA, memoId: written.id })).toEqual({ status: 'not-found' });
    expect(await act(editMemo, { actor: ADA, memoId: written.id, text: 'Gone.', expectedAt: edited.editedAt, now: T0 + 5 })).toEqual({ status: 'not-found' });
    expect(await list({ kind: 'study' })).toEqual({ status: 'memos', memos: [], people: [] });
  });

  it('stores a memo as written up to its length bound, and nothing longer or empty', async () => {
    const full = `  Line one.\n${'x'.repeat(MAX_MEMO_CHARS)}`.slice(0, MAX_MEMO_CHARS);
    const written = await memo(ADA, { kind: 'study' }, full);
    expect(written.text).toBe(full);

    expect(await act(addMemo, { actor: ADA, studyId: STUDY, target: { kind: 'study' }, text: `${full}x`, now: T0 })).toEqual({ status: 'too-long' });
    expect(await act(editMemo, { actor: ADA, memoId: written.id, text: `${full}x`, expectedAt: written.at, now: T0 + 1 })).toEqual({ status: 'too-long' });
    expect(await act(addMemo, { actor: ADA, studyId: STUDY, target: { kind: 'study' }, text: '', now: T0 })).toEqual({ status: 'unavailable' });
    expect(await sql('SELECT text FROM memos')).toEqual([{ text: full }]);
  });

  it('attaches to a study, an interview, a passage, a code or a pattern of its own study, and to nothing else', async () => {
    const comparison: CrossCaseReading = {
      id: 'comparison-1', studyId: STUDY, runId: 'run-1',
      patterns: [{ id: 'pattern-1', heading: 'Quiet dropping', centralIdea: 'Work is set aside without telling anyone.', supporting: [], challenging: [] }],
      divergences: [], limitations: [],
    };
    await sql('INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES (?, ?, ?, ?)', comparison.id, STUDY, comparison.runId, JSON.stringify(comparison));
    await seedStudy('study-2', []);
    await seedInterview('session-elsewhere', [{ i: 'Hello.' }, { p: 'Hello there, interviewer.' }], { studyId: 'study-2' });
    const elsewhere = await passageOn('session-elsewhere');

    const targets: MemoTarget[] = [
      { kind: 'study' },
      { kind: 'interview', interviewId: 'session-a' },
      { kind: 'passage', passageId: await passageOn('session-a') },
      { kind: 'code', codeId: CODE.id },
      { kind: 'pattern', crossCaseId: comparison.id, patternId: 'pattern-1' },
    ];
    for (const target of targets) {
      const written = await memo(ADA, target, `About the ${target.kind}.`);
      expect((await list(target) as { memos: Memo[] }).memos).toEqual([written]);
    }

    for (const target of [
      { kind: 'interview', interviewId: 'session-elsewhere' },
      { kind: 'passage', passageId: elsewhere },
      { kind: 'code', codeId: 'code-nobody-added' },
      { kind: 'pattern', crossCaseId: comparison.id, patternId: 'pattern-9' },
    ] satisfies MemoTarget[]) {
      expect({ target, reply: await act(addMemo, { actor: ADA, studyId: STUDY, target, text: 'Stray.', now: T0 }) })
        .toEqual({ target, reply: { status: 'not-found' } });
    }
    expect(await sql('SELECT COUNT(*) AS n FROM memos')).toEqual([{ n: targets.length }]);
  });
});

describe('deleting an interview', () => {
  it('removes its passages, the decisions on them and the memos on it and on them, and nothing of another interview', async () => {
    await seedInterview('session-b', [{ i: 'What do you set aside first?' }, { p: 'Nothing, I stay late and finish it.' }], { number: 2 });
    const marks: Record<string, { person: string; model: string }> = {};
    for (const interviewId of ['session-a', 'session-b']) {
      const person = await passageOn(interviewId);
      const model = `model-passage-${interviewId}`;
      await sql(
        `INSERT INTO passages (id, interview_id, reading_id, text, model_reason) VALUES (?, ?, 'reading-1', 'words the model quoted', 'Why the model chose it.')`,
        model, interviewId,
      );
      for (const passageId of [person, model]) {
        await act(setDecision, { actor: ADA, target: { kind: 'passage', passageId }, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 });
        await memo(BEN, { kind: 'passage', passageId }, 'On the passage.');
      }
      await memo(ADA, { kind: 'interview', interviewId }, 'On the interview.');
      marks[interviewId] = { person, model };
    }
    await memo(ADA, { kind: 'study' }, 'On the study.');

    await inObject((ws) => deleteInterviewMarks(ws, STUDY, 'session-a'));

    const kept = marks['session-b'];
    expect(await sql('SELECT id FROM passages ORDER BY id')).toEqual([kept.person, kept.model].sort().map((id) => ({ id })));
    expect((await sql<{ target_json: string }>('SELECT target_json FROM researcher_decisions')).map((row) => JSON.parse(row.target_json).passageId).sort())
      .toEqual([kept.person, kept.model].sort());
    expect((await sql<{ target_json: string }>('SELECT target_json FROM memos ORDER BY target_key')).map((row) => JSON.parse(row.target_json)))
      .toEqual(expect.arrayContaining([
        { kind: 'study' },
        { kind: 'interview', interviewId: 'session-b' },
        { kind: 'passage', passageId: kept.person },
        { kind: 'passage', passageId: kept.model },
      ]));
    expect(await sql('SELECT COUNT(*) AS n FROM memos')).toEqual([{ n: 4 }]);
  });
});
