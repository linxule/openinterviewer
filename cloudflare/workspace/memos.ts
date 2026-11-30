// Memos: a person's notes on a study, an interview, a passage, a code or a
// pattern of a comparison. Anyone who can edit writes one; only its author
// edits or deletes it; two people's memos on one target are two rows. A
// memo's text is stored as written.

import { MAX_MEMO_CHARS, targetKey, type Memo, type MemoTarget } from '../../src/lib/reading/types';
import { grantee, type ResearcherStep } from './access';
import { bumpMutationSeq } from './context';
import { peopleByIds } from './names';
import { deletePassages, inCodebook, passageIdsOf, studyOf } from './passages';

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
 * Whether an interview, a passage or a pattern is in the study. A study's own
 * memos and a code's name no row of their own.
 */
function inStudy(sql: SqlStorage, studyId: string, target: MemoTarget): boolean {
  return target.kind === 'study' || target.kind === 'code' || studyOf(sql, target) === studyId;
}

/**
 * The target as stored, when a memo can be written on it: it is in the study,
 * so an interview or a passage that has been deleted takes no memo that would
 * outlive it, and a code is one the codebook holds.
 */
function targetIn(sql: SqlStorage, studyId: string, target: MemoTarget): MemoTarget | null {
  if (!inStudy(sql, studyId, target)) return null;
  switch (target.kind) {
    case 'study': return { kind: 'study' };
    case 'code': return inCodebook(sql, studyId, target.codeId) ? { kind: 'code', codeId: target.codeId } : null;
    case 'interview': return { kind: 'interview', interviewId: target.interviewId };
    case 'passage': return { kind: 'passage', passageId: target.passageId };
    case 'pattern': return { kind: 'pattern', crossCaseId: target.crossCaseId, patternId: target.patternId };
  }
}

/** The reply for a text outside 1 to MAX_MEMO_CHARS, which the table refuses. */
function outOfBounds(text: string): { status: 'too-long' } | { status: 'invalid' } | null {
  if (text.length > MAX_MEMO_CHARS) return { status: 'too-long' };
  return text.length === 0 ? { status: 'invalid' } : null;
}

/** An interview and its passages, as what memos attach to. */
function withPassageTargets(interviewId: string, passageIds: string[]): MemoTarget[] {
  return [{ kind: 'interview', interviewId }, ...passageIds.map((passageId) => ({ kind: 'passage' as const, passageId }))];
}

/** A target's memos, oldest first; with `withPassages`, an interview's come with those on its passages. */
export const listMemos: ResearcherStep<'listMemos'> = (ws, _grant, input) => {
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
  const refused = outOfBounds(input.text);
  if (refused) return refused;
  const target = targetIn(ws.sql, input.studyId, input.target);
  if (!target) return { status: 'not-found' };
  const memo: Memo = { id: crypto.randomUUID(), studyId: input.studyId, target, by: grantee(grant).id, at: input.now, editedAt: null, text: input.text };
  ws.sql.exec(
    'INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    memo.id, memo.studyId, targetKey(target), JSON.stringify(target), memo.by, memo.at, memo.text,
  );
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'added', memo };
};

export const editMemo: ResearcherStep<'editMemo'> = (ws, grant, input) => {
  const memo = readMemo(ws.sql, input.memoId);
  if (!memo) return { status: 'not-found' };
  if (memo.by !== grantee(grant).id) return { status: 'not-yours' };
  const refused = outOfBounds(input.text);
  if (refused) return refused;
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
  bumpMutationSeq(ws.sql, Date.now());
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
