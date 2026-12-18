// The study-owned notebook. Reservations and settlements are CAS operations;
// no provider I/O and no source transcript copies live in these artifacts.
import { authorize } from './access';
import type { Actor } from '../../src/lib/people/types';
import type * as E from '../../src/lib/exploration/types';
import { MAX_EXPLORATION_ANSWERS, MAX_EXPLORATION_PAGE_SIZE } from '../../src/lib/exploration/types';
import {
  MAX_EXPLORATION_ARTIFACT_BYTES,
  hasExplorationIdentity, isCompleteExplorationInput, isExplorationAnswer, isExplorationId, isExplorationDigest,
  isExplorationReservation, isFailExplorationInput, projectStoredAnswer,
} from '../../src/lib/exploration/validation';
import { normalizeComparisonGroups } from '../../src/lib/reading/types';
import { serializedBytes } from '../../src/lib/byteSize';
import { bumpMutationSeq, gate, RECEIPT_TTL_MS, type WorkspaceContext } from './context';
import { CorruptRecordError } from './projection';
import { isPlainObject, isSafeTime, logCorruptRecord, logStorageFailure, MAX_COLLECTION_BYTES, readStudyWithCurrent } from './studies';

export type ExplorationAnswerRow = {
  id: string; study_id: string; record_json: string; request_fingerprint: string;
  created_at: number; updated_at: number; status: string;
};

export function decodeAnswerRow(row: ExplorationAnswerRow, accepts = hasExplorationIdentity): E.ExplorationAnswer | null {
  try {
    const answer: unknown = JSON.parse(row.record_json);
    return accepts(answer) && answer.id === row.id && answer.studyId === row.study_id
      && answer.requestFingerprint === row.request_fingerprint && answer.status === row.status
      && answer.createdAt === row.created_at && answer.updatedAt === row.updated_at ? projectStoredAnswer(answer) : null;
  } catch { return null; }
}

function readAnswer(ws: WorkspaceContext, studyId: string, id: string): E.ExplorationAnswer | null | 'corrupt' {
  const row = ws.sql.exec<ExplorationAnswerRow>(`SELECT * FROM exploration_answers WHERE study_id = ? AND id = ?`, studyId, id).toArray()[0];
  if (!row) return null;
  return decodeAnswerRow(row) ?? 'corrupt';
}

function parentRevision(ws: WorkspaceContext, studyId: string): number | null {
  const parent = readStudyWithCurrent(ws, studyId);
  if (!parent) return null;
  if (!parent.current) throw new CorruptRecordError('record');
  return parent.study.revision;
}

function sourcesLive(ws: WorkspaceContext, answer: E.ExplorationAnswer): boolean {
  return answer.scope.sources.every(source => {
    const row = ws.sql.exec<{ study_id: string; study_revision: number | null }>(
      `SELECT i.study_id, COALESCE(s.revision, i.study_revision, CASE WHEN i.record_json IS NOT NULL AND json_valid(i.record_json)
         THEN json_extract(i.record_json, '$.studyRevision') END) AS study_revision
       FROM interviews i LEFT JOIN sessions s ON s.id_digest = i.session_digest
       WHERE i.id = ?`, source.interviewId,
    ).toArray()[0];
    return row && row.study_id === answer.studyId && row.study_revision === source.studyRevision;
  });
}

function save(ws: WorkspaceContext, answer: E.ExplorationAnswer): E.ExplorationWriteOutcome {
  if (!isStorableExplorationAnswer(answer)) return { status: 'unavailable' };
  ws.sql.exec(`UPDATE exploration_answers SET record_json = ?, updated_at = ?, status = ? WHERE id = ? AND study_id = ?`,
    JSON.stringify(answer), answer.updatedAt, answer.status, answer.id, answer.studyId);
  bumpMutationSeq(ws.sql, answer.updatedAt);
  return { status: 'saved', answer };
}

function sameJson(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, member: unknown) => isPlainObject(member)
    ? Object.fromEntries(Object.keys(member).sort().map(key => [key, member[key]])) : member);
  return canonical(left) === canonical(right);
}

function validSelectionGroups(selection: Record<string, unknown>, sources: unknown): boolean {
  if (!Object.keys(selection).every(key => key === 'interviewIds' || key === 'revisions' || key === 'filters' || key === 'groups')) return false;
  const groups = normalizeComparisonGroups(selection.groups);
  if (!groups || !Array.isArray(sources)) return false;
  const sourceIds = new Set<string>();
  for (const source of sources) {
    if (!isPlainObject(source) || typeof source.interviewId !== 'string') return false;
    sourceIds.add(source.interviewId);
  }
  const selectedIds = selection.interviewIds === undefined
    ? null
    : new Set(Array.isArray(selection.interviewIds) ? selection.interviewIds.filter((id): id is string => typeof id === 'string') : []);
  for (const group of groups) {
    for (const id of group.interviewIds) {
      if (!sourceIds.has(id)) return false;
      if (selectedIds !== null && !selectedIds.has(id)) return false;
    }
  }
  return true;
}

/** Accepts `selection.groups` even before the shared closed validators carry it; all other fields keep `isExplorationAnswer`. */
export function isStorableExplorationAnswer(value: unknown): value is E.ExplorationAnswer & Record<string, unknown> {
  if (isExplorationAnswer(value)) return true;
  if (!isPlainObject(value) || !isPlainObject(value.scope) || !isPlainObject(value.scope.selection)) return false;
  const selection = value.scope.selection;
  if (selection.groups === undefined || !validSelectionGroups(selection, value.scope.sources)) return false;
  const { groups: _groups, ...selectionWithout } = selection;
  const stripped = { ...value, scope: { ...value.scope, selection: selectionWithout } };
  return isExplorationAnswer(stripped) && serializedBytes(value) <= MAX_EXPLORATION_ARTIFACT_BYTES;
}

function isStorableExplorationReservation(value: unknown): value is E.ExplorationReservation {
  if (isExplorationReservation(value)) return true;
  if (!isPlainObject(value) || Object.keys(value).length !== 3
    || !Object.keys(value).every(key => key === 'answer' || key === 'keyDigest' || key === 'expectedStudyRevision')) return false;
  return isStorableExplorationAnswer(value.answer)
    && value.answer.status === 'running'
    && isExplorationDigest(value.keyDigest)
    && typeof value.expectedStudyRevision === 'number'
    && Number.isSafeInteger(value.expectedStudyRevision)
    && value.expectedStudyRevision >= 1;
}

/** The project membership and the data it grants are read in the very same SQLite transaction. */
function inNotebook<const T>(ws: WorkspaceContext, actor: Actor, studyId: string, action: 'see' | 'analyze', step: () => T): T | E.NotebookAccessRefusal {
  return ws.storage.transactionSync(() => {
    if (actor?.kind !== 'person') return { status: 'forbidden' };
    const grant = authorize(ws, actor, action, { kind: 'study', studyId });
    if (grant.status === 'not-found') return { status: 'study-not-found' };
    return grant.status === 'granted' ? step() : { status: 'forbidden' };
  });
}

export async function lookup(ws: WorkspaceContext, actor: Actor, input: { studyId: string; keyDigest: string; requestFingerprint: string }): Promise<E.ExplorationLookupOutcome> {
  try {
    if (!isPlainObject(input) || !isExplorationId(input.studyId) || !isExplorationDigest(input.keyDigest)
      || !isExplorationDigest(input.requestFingerprint)) return { status: 'unavailable' };
    return inNotebook(ws, actor, input.studyId, 'analyze', () => {
      if (!gate(ws, 'read').ok) return { status: 'unavailable' };
      const receipt = ws.sql.exec<{ fingerprint: string; target_id: string | null; disposition: string; result_json: string | null }>(
        `SELECT fingerprint, target_id, disposition, result_json FROM idempotency_receipts WHERE operation_family = 'exploration' AND key_digest = ?`, input.keyDigest,
      ).toArray()[0];
      if (!receipt) return { status: 'not-found' };
      if (receipt.fingerprint !== input.requestFingerprint || receipt.target_id !== input.studyId
        || receipt.disposition !== 'reserved' || !receipt.result_json) return { status: 'key-reuse' };
      const answer = readAnswer(ws, input.studyId, receipt.result_json);
      if (!answer || answer === 'corrupt') return { status: 'unavailable' };
      return { status: 'found', answer };
    });
  } catch (error) { logStorageFailure('lookupExploration', error); return { status: 'unavailable' }; }
}

export async function reserve(ws: WorkspaceContext, actor: Actor, input: E.ExplorationReservation): Promise<E.ExplorationReserveOutcome> {
  try {
    if (!isStorableExplorationReservation(input)) return { status: 'unavailable' };
    return inNotebook(ws, actor, input.answer.studyId, 'analyze', () => {
      if (!gate(ws, 'researcher-mutation').ok) return { status: 'held' };
      const { answer } = input;
      const parent = parentRevision(ws, answer.studyId);
      if (parent === null) return { status: 'study-not-found' };
      const receipt = ws.sql.exec<{ fingerprint: string; disposition: string; result_json: string | null; target_id: string | null }>(
        `SELECT fingerprint, disposition, result_json, target_id FROM idempotency_receipts
         WHERE operation_family = 'exploration' AND key_digest = ?`, input.keyDigest,
      ).toArray()[0];
      // Notebook identities are durable for the answer's lifetime. Even if a
      // receipt's cleanup horizon passed, it remains binding while present.
      if (receipt) {
        if (receipt.fingerprint !== answer.requestFingerprint || receipt.target_id !== answer.studyId
          || receipt.disposition !== 'reserved' || !receipt.result_json) return { status: 'key-reuse' };
        const original = readAnswer(ws, answer.studyId, receipt.result_json);
        if (!original || original === 'corrupt') return { status: 'unavailable' };
        return { status: 'replay', answer: original };
      }
      if (parent !== input.expectedStudyRevision) return { status: 'revision-stale' };
      if (!sourcesLive(ws, answer)) return { status: 'unavailable' };
      if (answer.parentAnswerId) {
        const parent = readAnswer(ws, answer.studyId, answer.parentAnswerId);
        if (!parent || parent === 'corrupt' || parent.status !== 'complete') return { status: 'unavailable' };
      }
      const count = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM exploration_answers WHERE study_id = ?`, answer.studyId).one().n;
      if (count >= MAX_EXPLORATION_ANSWERS) return { status: 'quota' };
      if (ws.sql.exec(`SELECT 1 FROM exploration_answers WHERE id = ?`, answer.id).toArray().length > 0) return { status: 'key-reuse' };
      ws.sql.exec(`INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'running')`, answer.id, answer.studyId, JSON.stringify(answer), answer.requestFingerprint, answer.createdAt, answer.updatedAt);
      ws.sql.exec(`INSERT INTO idempotency_receipts
        (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
        VALUES ('exploration', ?, ?, ?, 'reserved', ?, ?, ?)`,
      input.keyDigest, answer.requestFingerprint, answer.studyId, answer.id, answer.createdAt, Number.MAX_SAFE_INTEGER);
      bumpMutationSeq(ws.sql, answer.createdAt);
      return { status: 'created', answer };
    });
  } catch (error) { logStorageFailure('reserveExploration', error); return { status: 'unavailable' }; }
}

export async function get(ws: WorkspaceContext, actor: Actor, input: { studyId: string; answerId: string }): Promise<E.ExplorationReadOutcome> {
  try {
    if (!isPlainObject(input) || !isExplorationId(input.studyId) || !isExplorationId(input.answerId)) return { status: 'unavailable' };
    return inNotebook(ws, actor, input.studyId, 'see', () => {
      if (!gate(ws, 'read').ok) return { status: 'unavailable' };
      const answer = readAnswer(ws, input.studyId, input.answerId);
      if (answer === 'corrupt') { logCorruptRecord('getExploration'); return { status: 'unavailable' }; }
      return answer ? { status: 'found', answer } : { status: 'not-found' };
    });
  } catch (error) { logStorageFailure('getExploration', error); return { status: 'unavailable' }; }
}

export async function list(ws: WorkspaceContext, actor: Actor, input: { studyId: string; maximum: number; pageSize?: number; cursor?: string | null }): Promise<E.ExplorationListOutcome> {
  try {
    if (!isPlainObject(input) || !isExplorationId(input.studyId) || !Number.isSafeInteger(input.maximum)
      || input.maximum < 1 || input.maximum > MAX_EXPLORATION_ANSWERS) return { status: 'unavailable' };
    const paged = input.pageSize !== undefined;
    if (paged && (!Number.isSafeInteger(input.pageSize) || input.pageSize! < 1 || input.pageSize! > MAX_EXPLORATION_PAGE_SIZE)) return { status: 'unavailable' };
    if (!paged && input.cursor !== undefined && input.cursor !== null) return { status: 'unavailable' };
    let cursor: { at: number; id: string } | null = null;
    if (input.cursor !== undefined && input.cursor !== null) {
      if (typeof input.cursor !== 'string') return { status: 'unavailable' };
      const match = /^([0-9]{1,16}):([A-Za-z0-9_-]{1,120})$/.exec(input.cursor);
      if (!match || !Number.isSafeInteger(Number(match[1]))) return { status: 'unavailable' };
      cursor = { at: Number(match[1]), id: match[2] };
    }
    return inNotebook(ws, actor, input.studyId, 'see', () => {
      if (!gate(ws, 'read').ok) return { status: 'unavailable' };
      const size = ws.sql.exec<{ n: number; bytes: number | null }>(
        `SELECT COUNT(*) AS n, SUM(length(CAST(record_json AS BLOB))) AS bytes FROM exploration_answers WHERE study_id = ?`, input.studyId,
      ).one();
      // Refuse oversized RPC assemblies truthfully, never truncate the list.
      if (size.n > input.maximum || (!paged && (size.bytes ?? 0) > MAX_COLLECTION_BYTES)) return { status: 'too-large' };
      const limit = paged ? input.pageSize! : input.maximum;
      const rows = ws.sql.exec<ExplorationAnswerRow>(`SELECT * FROM exploration_answers WHERE study_id = ?
        ${cursor ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''}
        ORDER BY created_at DESC, id DESC LIMIT ?`, input.studyId,
      ...(cursor ? [cursor.at, cursor.at, cursor.id] : []), limit + (paged ? 1 : 0)).toArray();
      const answers: E.ExplorationAnswer[] = [];
      for (const row of rows.slice(0, limit)) {
        const answer = decodeAnswerRow(row);
        if (!answer) { logCorruptRecord('listExplorations'); return { status: 'unavailable' }; }
        answers.push(answer);
      }
      const last = answers[answers.length - 1];
      return { status: 'ok', answers, ...(paged ? { nextCursor: rows.length > limit && last ? `${last.createdAt}:${last.id}` : null } : {}) };
    });
  } catch (error) { logStorageFailure('listExplorations', error); return { status: 'unavailable' }; }
}

export async function complete(ws: WorkspaceContext, actor: Actor, input: E.CompleteExplorationInput): Promise<E.ExplorationWriteOutcome> {
  try {
    if (!isCompleteExplorationInput(input)) return { status: 'unavailable' };
    return inNotebook(ws, actor, input.studyId, 'analyze', () => {
      if (!gate(ws, 'researcher-mutation').ok) return { status: 'held' };
      const current = readAnswer(ws, input.studyId, input.answerId);
      if (!current) return { status: 'not-found' };
      if (current === 'corrupt') return { status: 'unavailable' };
      if (current.requestFingerprint !== input.requestFingerprint || !sourcesLive(ws, current)) return { status: 'conflict' };
      if (current.status === 'complete') {
        return sameJson(current.result, input.result) && sameJson(current.execution, input.execution)
          ? { status: 'saved', answer: current } : { status: 'conflict' };
      }
      if (current.status !== 'running' && current.status !== 'recovery-required') return { status: 'conflict' };
      const { failureKind: _failure, ...base } = current;
      const answer: E.ExplorationAnswer = { ...base, status: 'complete', result: input.result, execution: input.execution, updatedAt: input.now };
      return save(ws, answer);
    });
  } catch (error) { logStorageFailure('completeExploration', error); return { status: 'unavailable' }; }
}

export async function fail(ws: WorkspaceContext, actor: Actor, input: E.FailExplorationInput): Promise<E.ExplorationWriteOutcome> {
  try {
    if (!isFailExplorationInput(input)) return { status: 'unavailable' };
    return inNotebook(ws, actor, input.studyId, 'analyze', () => {
      if (!gate(ws, 'researcher-mutation').ok) return { status: 'held' };
      const current = readAnswer(ws, input.studyId, input.answerId);
      if (!current) return { status: 'not-found' };
      if (current === 'corrupt') return { status: 'unavailable' };
      if (current.requestFingerprint !== input.requestFingerprint) return { status: 'conflict' };
      if (current.status === input.status && current.failureKind === input.failureKind) return { status: 'saved', answer: current };
      if (current.status !== 'running') return { status: 'conflict' };
      const answer: E.ExplorationAnswer = { ...current, status: input.status, failureKind: input.failureKind, updatedAt: input.now };
      return save(ws, answer);
    });
  } catch (error) { logStorageFailure('failExploration', error); return { status: 'unavailable' }; }
}

const FOLLOWUP_DRAFT_FAMILY = 'followup-draft';
const FOLLOWUP_DRAFT_LEASE_MS = 135_000;

export async function reserveFollowupDraft(
  ws: WorkspaceContext,
  actor: Actor,
  input: E.ReserveFollowupDraftInput,
): Promise<E.ReserveFollowupDraftOutcome> {
  try {
    if (
      !isPlainObject(input)
      || !isExplorationId(input.studyId)
      || !isExplorationDigest(input.keyDigest)
      || !isExplorationDigest(input.fingerprint)
      || !isSafeTime(input.now)
    ) {
      return { status: 'unavailable' };
    }
    return inNotebook(ws, actor, input.studyId, 'analyze', (): E.ReserveFollowupDraftOutcome => {
      if (!gate(ws, 'researcher-ai').ok) return { status: 'held' };

      const receipt = ws.sql
        .exec<{
          fingerprint: string;
          target_id: string | null;
          disposition: string;
          result_json: string | null;
          created_at: number;
          expires_at: number;
        }>(
          `SELECT fingerprint, target_id, disposition, result_json, created_at, expires_at
             FROM idempotency_receipts
            WHERE operation_family = ? AND key_digest = ?`,
          FOLLOWUP_DRAFT_FAMILY,
          input.keyDigest,
        )
        .toArray()[0];

      if (receipt && receipt.expires_at > input.now) {
        if (receipt.disposition === 'deleted') return { status: 'study-not-found' };
        if (receipt.target_id !== input.studyId || receipt.fingerprint !== input.fingerprint) {
          return { status: 'key-reuse' };
        }
        if (receipt.disposition === 'complete' && receipt.result_json) {
          const parsed = JSON.parse(receipt.result_json) as E.FollowupDraftPayload;
          return { status: 'replay', ...parsed };
        }
        if (receipt.disposition === 'running') {
          if (input.now - receipt.created_at >= FOLLOWUP_DRAFT_LEASE_MS) {
            ws.sql.exec(
              `UPDATE idempotency_receipts SET disposition = 'recovery-required'
                WHERE operation_family = ? AND key_digest = ?`,
              FOLLOWUP_DRAFT_FAMILY,
              input.keyDigest,
            );
            bumpMutationSeq(ws.sql, input.now);
            return { status: 'recovery-required' };
          }
          return { status: 'in-progress' };
        }
        if (receipt.disposition === 'recovery-required') return { status: 'recovery-required' };
        if (receipt.disposition === 'failed') return { status: 'failed' };
        return { status: 'unavailable' };
      }

      ws.sql.exec(
        `INSERT INTO idempotency_receipts
           (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, 'running', NULL, ?, ?)
         ON CONFLICT (operation_family, key_digest) DO UPDATE SET
           fingerprint = excluded.fingerprint, target_id = excluded.target_id,
           disposition = 'running', result_json = NULL,
           created_at = excluded.created_at, expires_at = excluded.expires_at`,
        FOLLOWUP_DRAFT_FAMILY,
        input.keyDigest,
        input.fingerprint,
        input.studyId,
        input.now,
        input.now + RECEIPT_TTL_MS,
      );
      bumpMutationSeq(ws.sql, input.now);
      return { status: 'reserved' };
    });
  } catch (error) {
    logStorageFailure('reserveFollowupDraft', error);
    return { status: 'unavailable' };
  }
}

export async function settleFollowupDraft(
  ws: WorkspaceContext,
  actor: Actor,
  input: E.SettleFollowupDraftInput,
): Promise<E.SettleFollowupDraftOutcome> {
  try {
    if (
      !isPlainObject(input)
      || !isExplorationId(input.studyId)
      || !isExplorationDigest(input.keyDigest)
      || !isExplorationDigest(input.fingerprint)
      || !isSafeTime(input.now)
      || !isPlainObject(input.outcome)
    ) {
      return { status: 'unavailable' };
    }
    return inNotebook(ws, actor, input.studyId, 'analyze', (): E.SettleFollowupDraftOutcome => {
      if (!gate(ws, 'job-settlement').ok) return { status: 'held' };
      const receipt = ws.sql
        .exec<{ fingerprint: string; target_id: string | null; disposition: string; result_json: string | null }>(
          `SELECT fingerprint, target_id, disposition, result_json FROM idempotency_receipts
            WHERE operation_family = ? AND key_digest = ?`,
          FOLLOWUP_DRAFT_FAMILY,
          input.keyDigest,
        )
        .toArray()[0];
      if (!receipt || receipt.target_id !== input.studyId || receipt.fingerprint !== input.fingerprint) {
        return { status: 'unavailable' };
      }
      if (receipt.disposition === 'deleted') return { status: 'study-not-found' };
      if (receipt.disposition === 'complete') {
        const { kind, ...payload } = input.outcome;
        return kind === 'complete' && receipt.result_json && sameJson(JSON.parse(receipt.result_json), payload)
          ? { status: 'settled' } : { status: 'unavailable' };
      }
      if (input.outcome.kind === 'aborted') {
        ws.sql.exec(
          `DELETE FROM idempotency_receipts WHERE operation_family = ? AND key_digest = ?`,
          FOLLOWUP_DRAFT_FAMILY,
          input.keyDigest,
        );
        bumpMutationSeq(ws.sql, input.now);
        return { status: 'settled' };
      }
      if (input.outcome.kind === 'complete') {
        const payload: E.FollowupDraftPayload = {
          protocol: input.outcome.protocol,
          suggestion: input.outcome.suggestion,
          execution: input.outcome.execution,
        };
        ws.sql.exec(
          `UPDATE idempotency_receipts
              SET disposition = 'complete', result_json = ?, expires_at = ?
            WHERE operation_family = ? AND key_digest = ?`,
          JSON.stringify(payload),
          input.now + RECEIPT_TTL_MS,
          FOLLOWUP_DRAFT_FAMILY,
          input.keyDigest,
        );
      } else {
        ws.sql.exec(
          `UPDATE idempotency_receipts
              SET disposition = ?, result_json = NULL, expires_at = ?
            WHERE operation_family = ? AND key_digest = ?`,
          input.outcome.kind,
          input.now + RECEIPT_TTL_MS,
          FOLLOWUP_DRAFT_FAMILY,
          input.keyDigest,
        );
      }
      bumpMutationSeq(ws.sql, input.now);
      return { status: 'settled' };
    });
  } catch (error) {
    logStorageFailure('settleFollowupDraft', error);
    return { status: 'unavailable' };
  }
}
