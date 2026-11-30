// Memos, and what deleting an interview removes, against the real
// WorkspaceStore SQLite and its real authorization.
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteInterviewMarks } from '../../cloudflare/workspace/memos';
import { MAX_MEMO_CHARS, type Memo, type MemoTarget } from '../../src/lib/reading/types';
import type { Actor } from '../../src/lib/people/types';
import { T0, mutationSeq, sql } from './fixtures';
import { workspaceStub } from './helpers';
import { CODE, OTHER_STUDY, STUDY, inObject, seedComparison, seedInterview, seedWorkspace } from './marksFixtures';
import { EDITOR, OUTSIDER, OWNER, READER, asPerson, idOf } from './peopleFixtures';

type PersonActor = Extract<Actor, { kind: 'person' }>;

beforeEach(async () => {
  await seedWorkspace();
  await seedInterview('session-a', [{ i: 'What do you set aside first?' }, { p: 'The weekly report, and nobody noticed.' }]);
});

async function passageOn(interviewId: string): Promise<string> {
  const reply = await workspaceStub().addPassage({ actor: EDITOR, interviewId, span: { turn: 2, start: 4, end: 17 }, code: null, now: T0 });
  if (reply.status !== 'added') throw new Error(`addPassage ${reply.status}`);
  return reply.passage.id;
}

async function memo(actor: PersonActor, target: MemoTarget, text: string, now = T0): Promise<Memo> {
  const reply = await workspaceStub().addMemo({ actor, studyId: STUDY, target, text, now });
  if (reply.status !== 'added') throw new Error(`addMemo ${reply.status}`);
  return reply.memo;
}

const list = (target: MemoTarget, actor = EDITOR) => workspaceStub().listMemos({ actor, studyId: STUDY, target });

describe('memos', () => {
  it('keeps two people\'s memos on one passage, oldest first, with their authors', async () => {
    const target = { kind: 'passage', passageId: await passageOn('session-a') } as const;
    const before = await mutationSeq();

    const first = await workspaceStub().addMemo({ actor: EDITOR, studyId: STUDY, target, text: 'She laughs here.', now: T0 + 1 });
    const second = await memo(OWNER, target, 'Compare with interview 4.', T0 + 2);

    expect(first).toEqual({
      status: 'added',
      memo: { id: expect.any(String), studyId: STUDY, target, by: idOf(EDITOR), at: T0 + 1, editedAt: null, text: 'She laughs here.' },
    });
    expect(await mutationSeq()).toBe(before + 2);
    expect(await list(target)).toEqual({
      status: 'memos',
      memos: [(first as { memo: Memo }).memo, second],
      people: [asPerson(EDITOR), asPerson(OWNER)],
    });
  });

  it('lists an interview\'s memos with those on its passages in one read, and no other interview\'s', async () => {
    await seedInterview('session-b', [{ i: 'What do you set aside first?' }, { p: 'Nothing, I stay late and finish it.' }], { number: 2 });
    const interview = { kind: 'interview', interviewId: 'session-a' } as const;
    const onPassage = await memo(OWNER, { kind: 'passage', passageId: await passageOn('session-a') }, 'On a passage of it.', T0 + 1);
    const onInterview = await memo(EDITOR, interview, 'On the interview.', T0 + 2);
    await memo(EDITOR, { kind: 'passage', passageId: await passageOn('session-b') }, 'On another interview\'s passage.', T0 + 3);
    await memo(EDITOR, { kind: 'study' }, 'On the study.', T0 + 4);

    expect(await workspaceStub().listMemos({ actor: EDITOR, studyId: STUDY, target: interview, withPassages: true }))
      .toEqual({ status: 'memos', memos: [onPassage, onInterview], people: [asPerson(EDITOR), asPerson(OWNER)] });
    expect(await list(interview)).toEqual({ status: 'memos', memos: [onInterview], people: [asPerson(EDITOR)] });
  });

  it('lets only its author edit or delete a memo', async () => {
    const written = await memo(EDITOR, { kind: 'study' }, 'First thoughts.', T0 + 1);

    expect(await workspaceStub().editMemo({ actor: OWNER, memoId: written.id, text: 'Mine now.', expectedAt: written.at, now: T0 + 2 })).toEqual({ status: 'not-yours' });
    expect(await workspaceStub().deleteMemo({ actor: OWNER, memoId: written.id, now: T0 + 2 })).toEqual({ status: 'not-yours' });
    expect(await list({ kind: 'study' })).toMatchObject({ memos: [written] });

    // Saved in the millisecond it was written: the edit time still moves forward, so a stale tab is told.
    const edited = { ...written, text: 'Second thoughts.', editedAt: written.at + 1 };
    expect(await workspaceStub().editMemo({ actor: EDITOR, memoId: written.id, text: 'Second thoughts.', expectedAt: written.at, now: written.at }))
      .toEqual({ status: 'saved', memo: edited });
    // Another tab of hers still shows the memo as first written.
    expect(await workspaceStub().editMemo({ actor: EDITOR, memoId: written.id, text: 'Third thoughts.', expectedAt: written.at, now: T0 + 4 }))
      .toEqual({ status: 'conflict', current: edited });

    expect(await workspaceStub().deleteMemo({ actor: EDITOR, memoId: written.id, now: T0 + 5 })).toEqual({ status: 'deleted' });
    expect(await workspaceStub().deleteMemo({ actor: EDITOR, memoId: written.id, now: T0 + 5 })).toEqual({ status: 'not-found' });
    expect(await list({ kind: 'study' })).toEqual({ status: 'memos', memos: [], people: [] });
  });

  it('is read by a person who can read, and written only by one who can edit', async () => {
    const written = await memo(EDITOR, { kind: 'study' }, 'First thoughts.');

    expect(await list({ kind: 'study' }, READER)).toEqual({ status: 'memos', memos: [written], people: [asPerson(EDITOR)] });
    expect(await workspaceStub().addMemo({ actor: READER, studyId: STUDY, target: { kind: 'study' }, text: 'A reader\'s note.', now: T0 }))
      .toEqual({ status: 'forbidden' });
    expect(await sql('SELECT COUNT(*) AS n FROM memos')).toEqual([{ n: 1 }]);
  });

  it('stores a memo as written up to its length bound, and nothing longer or empty', async () => {
    const full = `  Line one.\n${'x'.repeat(MAX_MEMO_CHARS)}`.slice(0, MAX_MEMO_CHARS);
    const written = await memo(EDITOR, { kind: 'study' }, full);
    expect(written.text).toBe(full);

    expect(await workspaceStub().addMemo({ actor: EDITOR, studyId: STUDY, target: { kind: 'study' }, text: `${full}x`, now: T0 })).toEqual({ status: 'too-long' });
    expect(await workspaceStub().editMemo({ actor: EDITOR, memoId: written.id, text: `${full}x`, expectedAt: written.at, now: T0 + 1 })).toEqual({ status: 'too-long' });
    for (const text of ['', 7, null, ['Line one.']]) {
      expect({ text, reply: await workspaceStub().addMemo({ actor: EDITOR, studyId: STUDY, target: { kind: 'study' }, text: text as never, now: T0 }) })
        .toEqual({ text, reply: { status: 'invalid' } });
      expect({ text, reply: await workspaceStub().editMemo({ actor: EDITOR, memoId: written.id, text: text as never, expectedAt: written.at, now: T0 + 1 }) })
        .toEqual({ text, reply: { status: 'invalid' } });
    }
    expect(await sql('SELECT text FROM memos')).toEqual([{ text: full }]);
  });

  it('attaches to a study, an interview, a passage, a code or a pattern, each listed under its own target', async () => {
    await seedComparison('comparison-1', STUDY, 'pattern-1');
    const targets: MemoTarget[] = [
      { kind: 'study' },
      { kind: 'interview', interviewId: 'session-a' },
      { kind: 'passage', passageId: await passageOn('session-a') },
      { kind: 'code', codeId: CODE.id },
      { kind: 'pattern', crossCaseId: 'comparison-1', patternId: 'pattern-1' },
    ];
    for (const target of targets) {
      const written = await memo(EDITOR, target, `About the ${target.kind}.`);
      expect(await list(target)).toMatchObject({ memos: [written] });
    }
    // A code is one the study's codebook holds, to write a memo on it and to list them.
    const stray = { kind: 'code', codeId: 'code-nobody-added' } as const;
    expect(await workspaceStub().addMemo({ actor: EDITOR, studyId: STUDY, target: stray, text: 'Stray.', now: T0 })).toEqual({ status: 'not-found' });
    expect(await list(stray)).toEqual({ status: 'not-found' });
    // What is not a target at all is invalid, to write and to list.
    for (const target of [null, 'study', { kind: 'passage' }, { kind: 'pattern', crossCaseId: 'comparison-1' }, { kind: 'chapter', chapterId: 'c' }, { kind: 'interview', interviewId: 7 }]) {
      expect({ target, reply: await workspaceStub().addMemo({ actor: EDITOR, studyId: STUDY, target: target as never, text: 'Stray.', now: T0 }) })
        .toEqual({ target, reply: { status: 'invalid' } });
      expect({ target, reply: await list(target as never) }).toEqual({ target, reply: { status: 'invalid' } });
    }
  });

  it('neither writes nor lists on what belongs to a project its person is not in, paired with a study that is theirs', async () => {
    await seedComparison('comparison-1', STUDY, 'pattern-1');
    const passage = { kind: 'passage', passageId: await passageOn('session-a') } as const;
    const theirs: MemoTarget[] = [
      { kind: 'interview', interviewId: 'session-a' },
      passage,
      { kind: 'pattern', crossCaseId: 'comparison-1', patternId: 'pattern-1' },
    ];
    for (const target of theirs) await memo(EDITOR, target, 'Not for other projects.');

    for (const target of theirs) {
      expect({ target, reply: await workspaceStub().addMemo({ actor: OUTSIDER, studyId: OTHER_STUDY, target, text: 'Stray.', now: T0 }) })
        .toEqual({ target, reply: { status: 'not-found' } });
      expect({ target, reply: await workspaceStub().listMemos({ actor: OUTSIDER, studyId: OTHER_STUDY, target, withPassages: true }) })
        .toEqual({ target, reply: { status: 'not-found' } });
    }
    expect(await workspaceStub().addMemo({ actor: OUTSIDER, studyId: OTHER_STUDY, target: { kind: 'code', codeId: CODE.id }, text: 'Stray.', now: T0 }))
      .toEqual({ status: 'not-found' });
    expect(await sql('SELECT COUNT(*) AS n FROM memos WHERE study_id = ?', OTHER_STUDY)).toEqual([{ n: 0 }]);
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
        await workspaceStub().setDecision({ actor: EDITOR, target: { kind: 'passage', passageId }, change: { kind: 'exclude' }, expectedVersion: 0, now: T0 });
        await memo(OWNER, { kind: 'passage', passageId }, 'On the passage.');
      }
      await memo(EDITOR, { kind: 'interview', interviewId }, 'On the interview.');
      marks[interviewId] = { person, model };
    }
    await memo(EDITOR, { kind: 'study' }, 'On the study.');

    await inObject((ws) => deleteInterviewMarks(ws, STUDY, 'session-a'));

    const kept = [marks['session-b'].person, marks['session-b'].model].sort();
    expect(await sql('SELECT id FROM passages ORDER BY id')).toEqual(kept.map((id) => ({ id })));
    expect((await sql<{ target_json: string }>('SELECT target_json FROM researcher_decisions')).map((row) => JSON.parse(row.target_json).passageId).sort())
      .toEqual(kept);
    expect((await sql<{ target_json: string }>('SELECT target_json FROM memos')).map((row) => JSON.parse(row.target_json)))
      .toEqual(expect.arrayContaining([
        { kind: 'study' },
        { kind: 'interview', interviewId: 'session-b' },
        ...kept.map((passageId) => ({ kind: 'passage', passageId })),
      ]));
    expect(await sql('SELECT COUNT(*) AS n FROM memos')).toEqual([{ n: 4 }]);
  });
});
