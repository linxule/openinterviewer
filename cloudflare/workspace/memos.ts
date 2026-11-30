// Memos: a person's notes on a study, an interview, a passage, a code or a
// pattern of a comparison. Anyone who can edit writes one; only its author
// edits or deletes it; two people's memos on one target are two rows. A
// memo's text is stored as written.

import { MAX_MEMO_CHARS, targetKey, type Memo, type MemoTarget } from '../../src/lib/reading/types';
import { grantee, type ResearcherStep } from './access';
import { bumpMutationSeq } from './context';
import { peopleByIds } from './names';
import { deletePassages, inCodebook, isTarget, passageIdsOf, studyOf } from './passages';

export type MemoRow = { id: string; study_id: string; target_json: string; author_id: string; at: number; edited_at: number | null; text: string };
const COLUMNS = 'id, study_id, target_json, author_id, at, edited_at, text';

/** The one row-to-memo mapping. */
export function memoOf(row: MemoRow): Memo {
  return {
    id: row.id,
    studyId: row.study_id,
    target: JSON.parse(row.target_json),
    by: row.author_id,
    at: row.at,
    editedAt: row.edited_at,
    text: row.text,
  };
}

function readMemo(sql: SqlStorage, memoId: string): Memo | null {
  const row = sql.exec<MemoRow>(`SELECT ${COLUMNS} FROM memos WHERE id = ?`, memoId).toArray()[0];
  return row ? memoOf(row) : null;
}

/**
 * Whether what a memo is on is in the study: the study itself, a code its
 * codebook holds, or an interview, a passage or a pattern of its own. An
 * interview or a passage that has been deleted takes no memo that would
 * outlive it.
 */
function inStudy(sql: SqlStorage, studyId: string, target: MemoTarget): boolean {
  if (target.kind === 'study') return true;
  return target.kind === 'code' ? inCodebook(sql, studyId, target.codeId) : studyOf(sql, target) === studyId;
}

/** The target with only the fields its kind names, which is what a memo stores. */
function stored(target: MemoTarget): MemoTarget {
  switch (target.kind) {
    case 'study': return { kind: 'study' };
    case 'code': return { kind: 'code', codeId: target.codeId };
    case 'interview': return { kind: 'interview', interviewId: target.interviewId };
    case 'passage': return { kind: 'passage', passageId: target.passageId };
    case 'pattern': return { kind: 'pattern', crossCaseId: target.crossCaseId, patternId: target.patternId };
  }
}

/** The reply for what is not a memo's text: a string of 1 to MAX_MEMO_CHARS, which is what the table holds. */
function notText(text: unknown): { status: 'too-long' } | { status: 'invalid' } | null {
  if (typeof text !== 'string' || text.length === 0) return { status: 'invalid' };
  return text.length > MAX_MEMO_CHARS ? { status: 'too-long' } : null;
}

/** An interview and its passages, as what memos attach to. */
function withPassageTargets(interviewId: string, passageIds: string[]): MemoTarget[] {
  return [{ kind: 'interview', interviewId }, ...passageIds.map((passageId) => ({ kind: 'passage' as const, passageId }))];
}

/** A target's memos, oldest first; with `withPassages`, an interview's come with those on its passages. */
export const listMemos: ResearcherStep<'listMemos'> = (ws, _grant, input) => {
  if (!isTarget(input.target)) return { status: 'invalid' };
  if (!inStudy(ws.sql, input.studyId, input.target)) return { status: 'not-found' };
  const targets = input.withPassages && input.target.kind === 'interview'
    ? withPassageTargets(input.target.interviewId, passageIdsOf(ws.sql, input.target.interviewId))
    : [input.target];
  const memos = ws.sql
    .exec<MemoRow>(
      `SELECT ${COLUMNS} FROM memos WHERE study_id = ? AND target_key IN (SELECT value FROM json_each(?)) ORDER BY at, id`,
      input.studyId, JSON.stringify(targets.map(targetKey)),
    )
    .toArray()
    .map(memoOf);
  return { status: 'memos', memos, people: peopleByIds(ws, memos.map((memo) => memo.by)) };
};

export const addMemo: ResearcherStep<'addMemo'> = (ws, grant, input) => {
  if (!isTarget(input.target)) return { status: 'invalid' };
  const refused = notText(input.text);
  if (refused) return refused;
  if (!inStudy(ws.sql, input.studyId, input.target)) return { status: 'not-found' };
  const target = stored(input.target);
  const memo: Memo = { id: crypto.randomUUID(), studyId: input.studyId, target, by: grantee(grant).id, at: input.now, editedAt: null, text: input.text };
  ws.sql.exec(
    'INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    memo.id, memo.studyId, targetKey(target), JSON.stringify(target), memo.by, memo.at, memo.text,
  );
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'added', memo };
};

export const editMemo: ResearcherStep<'editMemo'> = (ws, grant, input) => {
  const refused = notText(input.text);
  if (refused) return refused;
  const memo = readMemo(ws.sql, input.memoId);
  if (!memo) return { status: 'not-found' };
  if (memo.by !== grantee(grant).id) return { status: 'not-yours' };
  const shown = memo.editedAt ?? memo.at;
  if (shown !== input.expectedAt) return { status: 'conflict', current: memo };
  // The edit time is what the next edit is compared with, so it always moves forward.
  const saved: Memo = { ...memo, text: input.text, editedAt: Math.max(input.now, shown + 1) };
  ws.sql.exec('UPDATE memos SET text = ?, edited_at = ? WHERE id = ?', saved.text, saved.editedAt, saved.id);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'saved', memo: saved };
};

export const deleteMemo: ResearcherStep<'deleteMemo'> = (ws, grant, input) => {
  const memo = readMemo(ws.sql, input.memoId);
  if (!memo) return { status: 'not-found' };
  if (memo.by !== grantee(grant).id) return { status: 'not-yours' };
  ws.sql.exec('DELETE FROM memos WHERE id = ?', memo.id);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'deleted' };
};

/**
 * Everything people and models marked on one interview: its passages, the
 * decisions on them, and the memos on it and on them. `deleteInterview` calls
 * this in the transaction that removes the interview.
 */
export function deleteInterviewMarks(ws: { sql: SqlStorage }, studyId: string, interviewId: string): void {
  for (const target of withPassageTargets(interviewId, deletePassages(ws.sql, interviewId))) ws.sql.exec('DELETE FROM memos WHERE study_id = ? AND target_key = ?', studyId, targetKey(target));
}
