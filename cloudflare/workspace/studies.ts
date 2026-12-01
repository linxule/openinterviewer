// Study rows, insert-only revisions, deletion fences and keyset cursors shared
// across WorkspaceStore domain modules.

import type * as Port from '../../src/lib/storage/types';
import { logRequestEvent, logRequestFailure } from '../../src/lib/requestLog';
import { HEX64, MAX_STUDY_REVISION } from '../../src/lib/wire/types';
import type * as Methods from '../../src/lib/storage/methods';
import type { StudyRevision } from '../../src/lib/protocol/types';
import { projectRevision } from '../../src/lib/protocol/project';
import { deletePassages } from './passages';
import {
  bumpMutationSeq,
  DELETION_FENCE_TTL_MS,
  gate,
  type OperationClass,
  type WorkspaceContext,
} from './context';

export const STUDY_ID = /^[A-Za-z0-9-]{1,128}$/;
export const INTERVIEW_ID = /^[A-Za-z0-9_-]{1,120}$/;
/** Measured ceiling for one assembled SQLite row; the platform limit is 2 MB. */
export const MAX_ROW_BYTES = 1_900_000;
/**
 * Stored (UTF-8) bytes one RPC response may carry. RPC serializes a string
 * holding any non-Latin-1 character as UTF-16, so mostly ASCII text can double
 * in transit; 12 MiB keeps the worst case under the 32 MiB RPC limit.
 */
export const MAX_COLLECTION_BYTES = 12 * 1024 * 1024;

export function isSafeTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_STUDY_REVISION;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64.test(value);
}

/** Content-free diagnosis of a structurally invalid row; the row is left unchanged. */
export function logCorruptRecord(operation: string): void {
  logRequestEvent({ event: 'workspace.store', reason: 'corrupt-record', operation });
}

export function logStorageFailure(operation: string, error: unknown): void {
  logRequestFailure({ event: 'workspace.store', reason: 'unavailable', operation }, error);
}

// ---------- Study rows ----------

export type StudyRow = {
  id: string;
  revision: number;
  created_at: number;
  updated_at: number;
  sample_fixture: number;
  project_id: string;
  collecting: Methods.Collecting;
  next_interview_number: number;
};

const STUDY_COLUMNS = 'id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number';

export function readStudyRow(ws: WorkspaceContext, studyId: string): StudyRow | null {
  const rows = ws.sql.exec<StudyRow>(`SELECT ${STUDY_COLUMNS} FROM studies WHERE id = ?`, studyId).toArray();
  return rows[0] ?? null;
}

// ---------- Deletion fences ----------

export type FenceKind = 'study' | 'interview';

/**
 * Whether a deleted id is still fenced. Sample-workspace fences block every
 * writer except the fixture seed, which passes `ignoreSampleFences`.
 */
export function isFenced(
  ws: WorkspaceContext,
  kind: FenceKind,
  targetId: string,
  now: number,
  options: { ignoreSampleFences?: boolean } = {},
): boolean {
  const rows = ws.sql
    .exec<{ sample_fixture: number }>(
      `SELECT sample_fixture FROM deletion_fences WHERE kind = ? AND target_id = ? AND expires_at > ?`,
      kind,
      targetId,
      now,
    )
    .toArray();
  if (rows.length === 0) return false;
  return !(options.ignoreSampleFences && rows[0].sample_fixture === 1);
}

export function writeFence(ws: WorkspaceContext, kind: FenceKind, targetId: string, now: number, sampleFixture: boolean): void {
  ws.sql.exec(
    `INSERT INTO deletion_fences (kind, target_id, deleted_at, expires_at, sample_fixture)
       VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (kind, target_id) DO UPDATE SET
       deleted_at = excluded.deleted_at,
       expires_at = excluded.expires_at,
       sample_fixture = MIN(deletion_fences.sample_fixture, excluded.sample_fixture)`,
    kind,
    targetId,
    now,
    now + DELETION_FENCE_TTL_MS,
    sampleFixture ? 1 : 0,
  );
}

// ---------- Keyset cursors ----------

/** A position after one row of a (created_at DESC, id) listing. */
export type KeysetCursor = { createdAt: number | string; id: string };

/**
 * The cursor carries the row's stored key values as JSON, unvalidated, so a
 * row whose id or created_at is malformed can still end a page: paging moves
 * past it (the row itself is left out as undecodable) instead of failing on
 * the next page. The values are only ever bound as SQL parameters.
 */
export function keysetCursorAfter(row: { created_at: unknown; id: unknown }): string {
  return JSON.stringify([row.created_at, row.id]);
}

export function parseKeysetCursor(cursor: string): KeysetCursor | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return null;
  const [createdAt, id] = parsed as unknown[];
  const validTime = (typeof createdAt === 'number' && Number.isFinite(createdAt)) || typeof createdAt === 'string';
  return validTime && typeof id === 'string' ? { createdAt, id } : null;
}

// ---------- 6.0 studies: a row and its insert-only revisions ----------

/** The hold a step replies when the workspace does not admit its operation class. */
export function holdFor(ws: WorkspaceContext, operation: OperationClass): { status: 'held'; reason: Port.WorkspaceHoldReason } | null {
  const checked = gate(ws, operation);
  return checked.ok ? null : { status: 'held', reason: checked.reason };
}

type RevisionRow = { study_id: string; revision: number; created_at: number; created_by: string | null; protocol_json: string };

const REVISION_COLUMNS = 'r.study_id, r.revision, r.created_at, r.created_by, r.protocol_json';

function decodeRevision(row: RevisionRow): StudyRevision {
  return projectRevision({
    studyId: row.study_id,
    revision: row.revision,
    createdAt: row.created_at,
    createdBy: row.created_by === null ? 'upgrade' : { by: row.created_by },
    protocol: JSON.parse(row.protocol_json),
  });
}

/** One stored version of a study, as it was saved. */
export function readStoredRevision(ws: WorkspaceContext, studyId: string, revision: number): StudyRevision | null {
  const row = ws.sql
    .exec<RevisionRow>(`SELECT ${REVISION_COLUMNS} FROM study_revisions r WHERE r.study_id = ? AND r.revision = ?`, studyId, revision)
    .toArray()[0];
  return row ? decodeRevision(row) : null;
}

type StudyWithCurrentRow = RevisionRow & {
  project_id: string;
  collecting: Methods.Collecting;
  study_created_at: number;
  study_updated_at: number;
};

/** A study with its current version. */
export function readStudyWithCurrent(ws: WorkspaceContext, studyId: string): { study: Methods.StudyView; current: StudyRevision } | null {
  const row = ws.sql
    .exec<StudyWithCurrentRow>(
      `SELECT ${REVISION_COLUMNS}, s.project_id, s.collecting, s.created_at AS study_created_at, s.updated_at AS study_updated_at
         FROM studies s JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
        WHERE s.id = ?`,
      studyId,
    )
    .toArray()[0];
  if (!row) return null;
  return {
    study: {
      id: row.study_id,
      projectId: row.project_id,
      revision: row.revision,
      collecting: row.collecting,
      createdAt: row.study_created_at,
      updatedAt: row.study_updated_at,
    },
    current: decodeRevision(row),
  };
}

/** Appends the study's next version; `study_revisions` refuses any other write to a version. */
export function insertRevision(ws: WorkspaceContext, revision: StudyRevision): void {
  ws.sql.exec(
    `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, ?, ?, ?, ?)`,
    revision.studyId,
    revision.revision,
    revision.createdAt,
    revision.createdBy === 'upgrade' ? null : revision.createdBy.by,
    JSON.stringify(revision.protocol),
  );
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
  const sessions = `SELECT id_digest FROM sessions WHERE study_id = ?`;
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
  sql.exec(`DELETE FROM readings WHERE interview_id IN (${interviews})`, studyId);
  sql.exec(`DELETE FROM cross_case_readings WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM run_sources WHERE run_id IN (SELECT id FROM analysis_runs WHERE study_id = ?)`, studyId);
  sql.exec(`DELETE FROM analysis_runs WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM analysis_jobs WHERE interview_id IN (${interviews})`, studyId);
  sql.exec(`DELETE FROM analysis WHERE interview_id IN (${interviews})`, studyId);
  sql.exec(`DELETE FROM budget_members WHERE member IN (${interviews})`, studyId);
  sql.exec(`UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL
    WHERE target_id = ? OR target_id IN (${interviews})`, studyId, studyId);
  sql.exec(`DELETE FROM turn_attempts WHERE session_digest IN (${sessions})`, studyId);
  sql.exec(`DELETE FROM turns WHERE session_digest IN (${sessions})`, studyId);
  sql.exec(`DELETE FROM sessions WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM interviews WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM exploration_answers WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM aggregates WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM participant_links WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM study_revisions WHERE study_id = ?`, studyId);
  sql.exec(`DELETE FROM studies WHERE id = ?`, studyId);
  writeFence(ws, 'study', studyId, now, sampleFixture);
  bumpMutationSeq(sql, now);
}
