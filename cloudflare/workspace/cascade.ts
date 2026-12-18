// Referential deletes run inside the same transaction as the authorizing operation.
import { targetKey } from '../../src/lib/reading/types';
import { bumpMutationSeq, DELETION_FENCE_TTL_MS, type WorkspaceContext } from './context';
import { passageIdsOf } from './passages';
import { writeFence } from './studies';

export function removeTurns(sql: SqlStorage, scope: 'session' | 'study', id: string): void {
  const match = scope === 'session' ? '= ?' : 'IN (SELECT id_digest FROM sessions WHERE study_id = ?)';
  sql.exec(`DELETE FROM session_stimulus_events WHERE session_digest ${match}`, id);
  sql.exec(`DELETE FROM turn_attempts WHERE session_digest ${match}`, id);
  sql.exec(`DELETE FROM turns WHERE session_digest ${match}`, id);
}

/** Remove the records that belong to an interview in either storage generation, individually or study-wide. */
function removeInterviewRows(sql: SqlStorage, column: 'id' | 'study_id', id: string, now: number): void {
  const match = column === 'id' ? '= ?' : 'IN (SELECT id FROM interviews WHERE study_id = ?)';
  sql.exec(
    `INSERT INTO idempotency_receipts (
       operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at
     )
     SELECT 'import-interview', study_id || ':' || idempotency_key, request_sha256, study_id, 'deleted', NULL, ?, ?
       FROM imported_interviews WHERE interview_id ${match}
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       disposition = 'deleted', result_json = NULL, expires_at = excluded.expires_at`,
    now,
    now + DELETION_FENCE_TTL_MS,
    id,
  );
  sql.exec(`DELETE FROM imported_turns WHERE interview_id ${match}`, id);
  sql.exec(`DELETE FROM imported_interviews WHERE interview_id ${match}`, id);
  sql.exec(`DELETE FROM readings WHERE interview_id ${match}`, id);
  sql.exec(`DELETE FROM analysis_jobs WHERE interview_id ${match}`, id);
  sql.exec(`DELETE FROM analysis WHERE interview_id ${match}`, id);
  sql.exec(`DELETE FROM budget_members WHERE member ${match}`, id);
  sql.exec(`UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL WHERE target_id ${match}`, id);
  sql.exec(`DELETE FROM interviews WHERE ${column} = ?`, id);
}

function deletePassages(sql: SqlStorage, interviewId: string): string[] {
  const ids = passageIdsOf(sql, interviewId);
  for (const passageId of ids) sql.exec('DELETE FROM researcher_decisions WHERE target_key = ?', targetKey({ kind: 'passage', passageId }));
  sql.exec('DELETE FROM passages WHERE interview_id = ?', interviewId);
  return ids;
}

export function removeInterview(ws: WorkspaceContext, interviewId: string, now: number): { status: 'deleted' | 'not-found' } {
  const { sql } = ws;
  const row = sql
    .exec<{ study_id: string; session_digest: string | null; sample_fixture: number }>(
      `SELECT study_id, session_digest, sample_fixture FROM interviews WHERE id = ?`,
      interviewId,
    )
    .toArray()[0];
  if (!row) return { status: 'not-found' };
  const passageIds = deletePassages(sql, interviewId);
  for (const passageId of passageIds) {
    sql.exec('DELETE FROM memos WHERE study_id = ? AND target_key = ?', row.study_id, targetKey({ kind: 'passage', passageId }));
  }
  sql.exec('DELETE FROM memos WHERE study_id = ? AND target_key = ?', row.study_id, targetKey({ kind: 'interview', interviewId }));
  // Cancel any pending, claimed or running comparison whose corpus included this interview so
  // startRun cannot send its words and late settleRun cannot attach a comparison over it.
  sql.exec(
    `UPDATE analysis_runs
        SET state = 'cancelled', failure_kind = NULL, terminal_at = ?,
            terminal_receipt_json = json_object('claimNonce', NULL, 'state', 'cancelled', 'at', ?),
            next_due_at = NULL, dispatch_state = 'none', claim_nonce = NULL, claim_expires_at = NULL, updated_at = ?
      WHERE kind = 'crossCase' AND state IN ('pending', 'claimed', 'started')
        AND EXISTS (SELECT 1 FROM run_sources s WHERE s.run_id = analysis_runs.id AND s.interview_id = ?)`,
    now, now, now, interviewId,
  );
  // Record each already-settled comparison whose source interview is being removed before its run_sources rows leave.
  sql.exec(
    `UPDATE analysis_runs
        SET model_json = json_set(model_json, '$.deletedInterviews', COALESCE(json_extract(model_json, '$.deletedInterviews'), 0) + 1)
      WHERE kind = 'crossCase' AND state != 'cancelled'
        AND EXISTS (SELECT 1 FROM run_sources s WHERE s.run_id = analysis_runs.id AND s.interview_id = ?)`,
    interviewId,
  );
  sql.exec(
    `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
     SELECT 'run-cancelled', id, 'deleted', ?, 'deleted', NULL, ?, ? FROM analysis_runs WHERE interview_id = ?
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       disposition = 'deleted', result_json = NULL, expires_at = excluded.expires_at`,
    interviewId, now, now + DELETION_FENCE_TTL_MS, interviewId,
  );
  sql.exec(`DELETE FROM run_sources WHERE interview_id = ?`, interviewId);
  sql.exec(`DELETE FROM analysis_runs WHERE interview_id = ?`, interviewId);
  const doomed = `WITH RECURSIVE doomed(id) AS (
       SELECT a.id FROM exploration_answers a, json_each(a.record_json, '$.scope.sources') s
        WHERE a.study_id = ? AND json_extract(s.value, '$.interviewId') = ?
       UNION
       SELECT c.id FROM exploration_answers c JOIN doomed d ON json_extract(c.record_json, '$.parentAnswerId') = d.id
        WHERE c.study_id = ?
     )`;
  const scope = [row.study_id, interviewId, row.study_id];
  sql.exec(`${doomed} UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL
    WHERE operation_family = 'exploration' AND target_id = ? AND result_json IN (SELECT id FROM doomed)`, ...scope, row.study_id);
  sql.exec(`${doomed} DELETE FROM exploration_answers WHERE id IN (SELECT id FROM doomed)`, ...scope);
  if (row.session_digest !== null) {
    removeTurns(sql, 'session', row.session_digest);
    if (row.sample_fixture === 1) {
      sql.exec(`DELETE FROM sessions WHERE id_digest = ? AND study_id = ?`, row.session_digest, row.study_id);
    }
  }
  removeInterviewRows(sql, 'id', interviewId, now);
  writeFence(ws, 'interview', interviewId, now, row.sample_fixture === 1);
  bumpMutationSeq(sql, now);
  return { status: 'deleted' };
}

/**
 * Removes a study and everything collected or made under it, and fences its
 * id and its interviews' ids so a late reply, a queued run or an import
 * cannot bring any of it back. Runs inside the caller's transaction.
 */
export function removeStudy(ws: WorkspaceContext, studyId: string, now: number, sampleFixture = false): void {
  const { sql } = ws;
  const sampleFlag = sampleFixture ? 1 : 0;
  const interviews = `SELECT id FROM interviews WHERE study_id = ?`;
  sql.exec(
    `INSERT INTO deletion_fences (kind, target_id, deleted_at, expires_at, sample_fixture)
     SELECT 'interview', id, ?, ?, ? FROM interviews WHERE study_id = ?
     ON CONFLICT (kind, target_id) DO UPDATE SET
       deleted_at = excluded.deleted_at, expires_at = excluded.expires_at,
       sample_fixture = MIN(deletion_fences.sample_fixture, excluded.sample_fixture)`,
    now, now + DELETION_FENCE_TTL_MS, sampleFlag, studyId,
  );
  for (const { id } of sql.exec<{ id: string }>(interviews, studyId).toArray()) deletePassages(sql, id);
  // The decisions on a comparison's patterns go with the comparison.
  sql.exec(
    `DELETE FROM researcher_decisions WHERE json_extract(target_json, '$.crossCaseId') IN (SELECT id FROM cross_case_readings WHERE study_id = ?)`,
    studyId,
  );
  sql.exec(`DELETE FROM memos WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM cross_case_readings WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM run_sources WHERE run_id IN (SELECT id FROM analysis_runs WHERE study_id = ?)`, studyId);
  sql.exec(`DELETE FROM analysis_runs WHERE study_id = ?`, studyId);
  // A sample may have moved. Only the dedicated project created by its seed is ours to remove.
  const seededProject = sql.exec<{ project_id: string }>(
    `DELETE FROM idempotency_receipts WHERE operation_family = 'sample-seed' AND key_digest = ?
     RETURNING json_extract(result_json, '$.projectId') AS project_id`, studyId,
  ).toArray()[0];
  sql.exec(`UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL WHERE target_id = ?`, studyId);
  removeTurns(sql, 'study', studyId);
  sql.exec(`DELETE FROM sessions WHERE study_id = ?`, studyId);
  removeInterviewRows(sql, 'study_id', studyId, now);
  sql.exec(`DELETE FROM exploration_answers WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM aggregates WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM participant_links WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM study_stimuli WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM study_revisions WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM studies WHERE id = ?`, studyId);
  if (seededProject) removeEmptyProject(ws, seededProject.project_id, now);
  writeFence(ws, 'study', studyId, now, sampleFixture);
  bumpMutationSeq(sql, now);
}

/** Only an empty project goes; people keep their identities and authorship in other projects. */
export function removeEmptyProject(ws: WorkspaceContext, projectId: string, now: number):
  { status: 'deleted' } | { status: 'not-empty'; studies: number } {
  const studies = ws.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM studies WHERE project_id = ?', projectId).one().n;
  if (studies > 0) return { status: 'not-empty', studies };
  ws.sql.exec('DELETE FROM project_members WHERE project_id = ?', projectId);
  if (ws.sql.exec('DELETE FROM projects WHERE id = ?', projectId).rowsWritten > 0) bumpMutationSeq(ws.sql, now);
  return { status: 'deleted' };
}
