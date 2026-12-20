// Durable analysis runs, readings and cross-case comparisons, plus preserved
// 5.x job rows read by operator reconciliation and transcript projection.
// Every entry re-checks workspace identity, recovery epoch, maintenance,
// parent existence and claim nonce. No provider call and no credential ever
// reaches this module.

import { METHODS } from '../../src/lib/storage/methods';
import type { InterviewAnalysisFailureKind } from '../../src/types';
import type * as Protocol from '../../src/lib/storage/analysisProtocol';
import {
  ANALYSIS_CLAIM_LEASE_MS,
  ANALYSIS_MAX_PRESTART_AGE_MS,
  isNonterminalJobState,
} from '../../src/lib/storage/analysisProtocol';
import { isProviderType, isWellFormedModelId, validBoundedText } from '../../src/lib/providerRegistry';
import { ANALYSIS_EFFORT, isReasoningEffort } from '../../src/lib/providers/effort';
import { utf8Bytes } from '../../src/lib/byteSize';
import { canonicalJson } from '../../src/lib/backup/format';
import type { Execution } from '../../src/lib/conversation/types';
import { extractAnalysisProtocol, sameAnalysisProtocol } from '../../src/lib/protocol/slices';
import type { ModelChoice, Protocol as StudyProtocol } from '../../src/lib/protocol/types';
import type { RunSource } from '../../src/lib/reading/crossCase';
import {
  effectivePassages,
  sameModelAndEffort,
  sameModelChoice,
  selectPinnedReading,
  type InterviewPassages,
  type ModelPassage,
  type PersonPassage,
} from '../../src/lib/reading/passages';
import { positionsOf } from '../../src/lib/reading/positions';
import {
  normalizeComparisonGroups,
  targetKey,
  type ComparisonGroup,
  type CrossCaseReading,
  type Passage,
  type PassageCode,
  type ResearcherDecision,
} from '../../src/lib/reading/types';
import type * as Methods from '../../src/lib/storage/methods';
import { logJobEvent, type JobOperation } from '../analysis/telemetry';
import {
  armAlarmNoLaterThan,
  bumpMutationSeq,
  DELETION_FENCE_TTL_MS,
  earliestJobDue,
  gate,
  readMeta,
  RECEIPT_TTL_MS,
  type OperationClass,
  type WorkspaceContext,
  type WorkspaceMeta,
} from './context';
import {
  ANALYSIS_COLUMNS,
  CorruptRecordError,
  type AnalysisRow,
} from './projection';
import { chargeBudgetWindows, isValidCounterList } from './budget';
import { peopleByIds } from './names';
import { decisionOf, type DecisionRow } from './passages';
import { MAX_STORED_AGGREGATE_BYTES } from './reads';
import {
  isPlainObject,
  isRevision,
  isSafeTime,
  MAX_ROW_BYTES,
  readStoredRevision,
  readStudyWithCurrent,
} from './studies';
import { transcriptOf } from './transcript';
import type { ObjectReply, OpenStep, ResearcherStep } from './access';
import { IDEMPOTENCY_KEY } from '../../src/lib/storage/types';

// ---------- Preserved 5.x job rows (operator & transcript projection) ----------

export type JobRow = {
  job_id: string;
  interview_id: string;
  generation: number;
  recovery_epoch: string;
  state: Protocol.AnalysisJobState;
  input_json: string;
  requested_provider: string;
  requested_model: string;
  allocated_at: number;
  updated_at: number;
  dispatch_state: 'unsent' | 'reserved' | 'sent' | 'none';
  dispatch_attempts: number;
  next_due_at: number | null;
  claim_nonce: string | null;
  claimed_at: number | null;
  claim_expires_at: number | null;
  started_at: number | null;
  terminal_at: number | null;
  failure_kind: string | null;
  terminal_receipt_json: string | null;
};

const JOB_COLUMNS = `job_id, interview_id, generation, recovery_epoch, state, input_json, requested_provider,
  requested_model, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at, claim_nonce,
  claimed_at, claim_expires_at, started_at, terminal_at, failure_kind, terminal_receipt_json`;

type TerminalReceipt = { claimNonce: string | null; state: Protocol.AnalysisJobState; at: number };

export function readJob(sql: SqlStorage, jobId: string): JobRow | null {
  return sql.exec<JobRow>(`SELECT ${JOB_COLUMNS} FROM analysis_jobs WHERE job_id = ?`, jobId).toArray()[0] ?? null;
}

export function readAnalysisRow(sql: SqlStorage, interviewId: string): AnalysisRow | null {
  return sql
    .exec<AnalysisRow>(`SELECT ${ANALYSIS_COLUMNS} FROM analysis WHERE interview_id = ?`, interviewId)
    .toArray()[0] ?? null;
}

/** A deleted study or interview stays fenced: nothing may recreate or settle it. */
export function isFenced(sql: SqlStorage, studyId: string, interviewId: string): boolean {
  const row = sql
    .exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM deletion_fences
        WHERE (kind = 'study' AND target_id = ?) OR (kind = 'interview' AND target_id = ?)`,
      studyId,
      interviewId,
    )
    .one();
  return row.n > 0;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function logCorrupt(operation: JobOperation): void {
  logJobEvent({ operation, reason: 'corrupt-record' });
}

/**
 * Last time a consumer invocation reached a run RPC past the workspace and
 * epoch fence. Operational liveness only: kept in the object's key-value
 * storage, outside the research tables, the backup families and the mutation
 * sequence.
 */
export const CONSUMER_CONTACT_KEY = 'analysis.consumerContactAt';

function recordConsumerContact(ws: WorkspaceContext): void {
  try {
    ws.storage.kv.put(CONSUMER_CONTACT_KEY, Date.now());
  } catch (error) {
    logJobEvent({ operation: 'consume', reason: 'unavailable', error });
  }
}

/** Null when none was recorded or it cannot be read: the watchdog then charges as specified. */
export function lastConsumerContactAt(ws: WorkspaceContext): number | null {
  try {
    const value = ws.storage.kv.get<unknown>(CONSUMER_CONTACT_KEY);
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

async function restoreLostWakeUp(ws: WorkspaceContext): Promise<void> {
  try {
    if (!gate(ws, 'job-settlement').ok) return;
    if ((await ws.storage.getAlarm()) !== null) return;
    const due = earliestJobDue(ws.sql);
    if (due !== null) await ws.storage.setAlarm(due);
  } catch (error) {
    logJobEvent({ operation: 'alarm', reason: 'unavailable', error });
  }
}

function objectNow(): number {
  return Date.now();
}

export type TerminalSettlement =
  | { state: 'failed'; failureKind: Exclude<InterviewAnalysisFailureKind, 'timeout'> }
  | { state: 'recovery-required' }
  | { state: 'cancelled' };

/**
 * Move a preserved nonterminal 5.x job to a terminal state during operator
 * freeze or recovery-epoch activation and project it onto the interview's
 * analysis row when the job is still its current generation.
 */
export function settleJob(
  sql: SqlStorage,
  job: JobRow,
  settlement: TerminalSettlement,
  claimNonce: string | null,
  now: number,
): void {
  const receipt: TerminalReceipt = { claimNonce, state: settlement.state, at: now };
  const failureKind = settlement.state === 'failed'
    ? settlement.failureKind
    : settlement.state === 'recovery-required' ? 'timeout' : null;
  sql.exec(
    `UPDATE analysis_jobs
        SET state = ?, failure_kind = ?, terminal_at = ?, terminal_receipt_json = ?, next_due_at = NULL,
            dispatch_state = 'none', updated_at = ?
      WHERE job_id = ?`,
    settlement.state,
    failureKind,
    now,
    JSON.stringify(receipt),
    now,
    job.job_id,
  );
  if (settlement.state === 'cancelled') return;
  sql.exec(
    `UPDATE analysis SET status = 'failed', failure_kind = ?, recovery_required = ?, updated_at = ?
      WHERE interview_id = ? AND current_generation = ?`,
    failureKind,
    settlement.state === 'recovery-required' ? 1 : 0,
    now,
    job.interview_id,
    job.generation,
  );
  bumpMutationSeq(sql, now);
}

type RetryReceiptRow = {
  fingerprint: string;
  target_id: string | null;
  disposition: string;
  result_json: string | null;
  expires_at: number;
};

// ---------- 6.0 runs, readings and comparisons ----------

export const READING_RECEIPT_FAMILY = 'reading-request';
export const CROSS_CASE_RECEIPT_FAMILY = 'crosscase-request';
export const RUN_CANCELLED_FAMILY = 'run-cancelled';

const RUN_ID = /^[A-Za-z0-9_-]{1,120}$/;
const RUN_NONCE = /^[A-Za-z0-9_-]{8,128}$/;
const RUN_FAILURE_KINDS = ['provider', 'invalid-response', 'too-large'] as const;

export type RunRow = {
  id: string;
  kind: 'reading' | 'crossCase';
  study_id: string;
  interview_id: string | null;
  generation: number | null;
  spec_revision: number;
  collection_revision: number | null;
  model_json: string;
  recovery_epoch: string;
  state: Methods.RunState;
  allocated_at: number;
  updated_at: number;
  dispatch_state: 'unsent' | 'reserved' | 'sent' | 'none';
  dispatch_attempts: number;
  next_due_at: number | null;
  claim_nonce: string | null;
  claimed_at: number | null;
  claim_expires_at: number | null;
  started_at: number | null;
  terminal_at: number | null;
  failure_kind: string | null;
  terminal_receipt_json: string | null;
};

const RUN_COLUMNS = `id, kind, study_id, interview_id, generation, spec_revision, collection_revision,
  model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts,
  next_due_at, claim_nonce, claimed_at, claim_expires_at, started_at, terminal_at, failure_kind, terminal_receipt_json`;

type RunTerminalReceipt = {
  claimNonce: string | null;
  state: Methods.RunState;
  at: number;
  execution?: Execution;
};

type PassageRow = {
  id: string;
  interview_id: string;
  reading_id: string | null;
  added_by: string | null;
  span_turn: number | null;
  span_start: number | null;
  span_end: number | null;
  text: string;
  code_id: string | null;
  code_proposed: string | null;
  model_reason: string | null;
};

const PASSAGE_COLUMNS = `id, interview_id, reading_id, added_by, span_turn, span_start, span_end, text, code_id, code_proposed, model_reason`;

export function readRun(sql: SqlStorage, runId: string): RunRow | null {
  return sql.exec<RunRow>(`SELECT ${RUN_COLUMNS} FROM analysis_runs WHERE id = ?`, runId).toArray()[0] ?? null;
}

function parseRunModel(modelJson: string): ModelChoice {
  let parsed: unknown;
  try {
    parsed = JSON.parse(modelJson);
  } catch {
    throw new CorruptRecordError('analysis');
  }
  if (!isPlainObject(parsed) || !isProviderType(parsed.provider) || !validBoundedText(parsed.model)) {
    throw new CorruptRecordError('analysis');
  }
  return {
    provider: parsed.provider,
    model: parsed.model,
    ...(isReasoningEffort(parsed.effort) ? { effort: parsed.effort } : {}),
  };
}

function readStoredRunModel(modelJson: string | null): ModelChoice | undefined {
  if (!modelJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(modelJson);
    if (isPlainObject(parsed) && isProviderType(parsed.provider) && validBoundedText(parsed.model)) {
      return {
        provider: parsed.provider,
        model: parsed.model,
        ...(isReasoningEffort(parsed.effort) ? { effort: parsed.effort } : {}),
      };
    }
  } catch {
    // Unrecognized historical/retired provider omits model rather than crashing read/list paths.
  }
  return undefined;
}

function isModelChoiceInput(value: unknown, checkEffort = true): value is ModelChoice {
  return (
    isPlainObject(value)
    && isProviderType(value.provider)
    && isWellFormedModelId(value.provider, value.model)
    && (!checkEffort || value.effort === undefined || isReasoningEffort(value.effort))
  );
}

function sanitizeModelChoice(choice: ModelChoice, preserveEffort = true): ModelChoice {
  return {
    provider: choice.provider,
    model: choice.model,
    ...(preserveEffort && choice.effort !== undefined ? { effort: choice.effort } : {}),
  };
}

function sameOptionalModelChoice(a: ModelChoice | null | undefined, b: ModelChoice | null | undefined): boolean {
  return a === null || a === undefined ? b === null || b === undefined : sameModelChoice(a, b);
}

export type StoredRunGroup = { id: string; label: string; firstOrd: number; originalCount: number };

function isStoredRunGroup(value: unknown): value is StoredRunGroup {
  return isPlainObject(value)
    && typeof value.id === 'string' && value.id.length > 0
    && typeof value.label === 'string' && value.label.length > 0
    && isSafeCount(value.firstOrd)
    && isSafeCount(value.originalCount);
}

/** Stored comparison groups sorted by `firstOrd`, each covering `firstOrd` up to the next group's `firstOrd`. */
export function runStoredGroups(modelJson: string | null): StoredRunGroup[] | undefined {
  if (!modelJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(modelJson);
    if (!isPlainObject(parsed) || !Array.isArray(parsed.groups) || !parsed.groups.every(isStoredRunGroup)) return undefined;
    return [...parsed.groups].sort((a, b) => a.firstOrd - b.firstOrd);
  } catch {
    return undefined;
  }
}

export function runReadingModel(modelJson: string | null): ModelChoice | undefined {
  if (!modelJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(modelJson);
    if (!isPlainObject(parsed) || !isPlainObject(parsed.readingModel)) return undefined;
    const rm = parsed.readingModel;
    if (!isProviderType(rm.provider) || !validBoundedText(rm.model)) return undefined;
    return {
      provider: rm.provider,
      model: rm.model,
      ...(isReasoningEffort(rm.effort) ? { effort: rm.effort } : {}),
    };
  } catch {
    return undefined;
  }
}

function groupIndexAtOrd(groups: readonly StoredRunGroup[], ord: number): number {
  let found = -1;
  for (let index = 0; index < groups.length; index += 1) {
    if (groups[index].firstOrd <= ord) found = index;
    else break;
  }
  return found;
}

/** Surviving interview ids per stored group, from `run_sources` rows in `ord` order. */
export function groupedInterviewIds(
  groups: readonly StoredRunGroup[],
  rows: ReadonlyArray<{ ord: number; interview_id: string }>,
): string[][] {
  const byGroup = groups.map(() => new Set<string>());
  for (const row of rows) {
    const index = groupIndexAtOrd(groups, row.ord);
    if (index >= 0) byGroup[index].add(row.interview_id);
  }
  return byGroup.map((set) => [...set]);
}

function deletedInterviewsOf(modelJson: string | null, remainingSourcesCount: number): number {
  if (!modelJson) return 0;
  try {
    const parsed = JSON.parse(modelJson) as { deletedInterviews?: unknown; sourceInterviews?: unknown };
    const deleted = isSafeCount(parsed?.deletedInterviews) ? parsed.deletedInterviews : 0;
    if (isSafeCount(parsed?.sourceInterviews)) {
      return Math.max(deleted, parsed.sourceInterviews - remainingSourcesCount);
    }
    return deleted;
  } catch {
    return 0;
  }
}

function receiptExecution(receiptJson: string | null): Execution | null {
  if (!receiptJson) return null;
  try {
    const parsed = JSON.parse(receiptJson) as { execution?: unknown };
    if (!isPlainObject(parsed.execution)) return null;
    const exec = parsed.execution;
    if (
      typeof exec.release !== 'string'
      || (exec.model !== null && typeof exec.model !== 'string')
      || (exec.routedProvider !== null && typeof exec.routedProvider !== 'string')
    ) {
      return null;
    }
    return { release: exec.release, model: exec.model, routedProvider: exec.routedProvider };
  } catch {
    return null;
  }
}

function runReceiptNonce(run: RunRow): string | null {
  if (!run.terminal_receipt_json) return null;
  try {
    const receipt = JSON.parse(run.terminal_receipt_json) as Partial<RunTerminalReceipt>;
    return typeof receipt.claimNonce === 'string' ? receipt.claimNonce : null;
  } catch {
    return null;
  }
}

function wasRunCancelled(sql: SqlStorage, runId: string): boolean {
  return sql
    .exec(`SELECT 1 FROM idempotency_receipts WHERE operation_family = ? AND key_digest = ? LIMIT 1`, RUN_CANCELLED_FAMILY, runId)
    .toArray().length > 0;
}

/** Remove a run whose parent interview or study was deleted so no reference dangles in a backup. */
export function removeOrphanedRun(sql: SqlStorage, run: RunRow, now: number): void {
  if (run.interview_id !== null) {
    sql.exec(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
       VALUES (?, ?, 'deleted', ?, 'deleted', NULL, ?, ?)
       ON CONFLICT (operation_family, key_digest) DO UPDATE SET
         disposition = 'deleted', result_json = NULL, expires_at = excluded.expires_at`,
      RUN_CANCELLED_FAMILY, run.id, run.interview_id, now, now + DELETION_FENCE_TTL_MS,
    );
  }
  sql.exec(`DELETE FROM run_sources WHERE run_id = ?`, run.id);
  sql.exec(`DELETE FROM analysis_runs WHERE id = ?`, run.id);
}

export type RunTerminalSettlement =
  | { state: 'failed'; failureKind: (typeof RUN_FAILURE_KINDS)[number] }
  | { state: 'recovery-required' }
  | { state: 'cancelled' };

export function settleRunTerminal(
  sql: SqlStorage,
  run: RunRow,
  settlement: RunTerminalSettlement,
  claimNonce: string | null,
  now: number,
): void {
  const receipt: RunTerminalReceipt = { claimNonce, state: settlement.state, at: now };
  const failureKind = settlement.state === 'failed'
    ? settlement.failureKind
    : settlement.state === 'recovery-required' ? 'timeout' : null;
  sql.exec(
    `UPDATE analysis_runs
        SET state = ?, failure_kind = ?, terminal_at = ?, terminal_receipt_json = ?, next_due_at = NULL,
            dispatch_state = 'none', updated_at = ?
      WHERE id = ?`,
    settlement.state,
    failureKind,
    now,
    JSON.stringify(receipt),
    now,
    run.id,
  );
  if (settlement.state !== 'cancelled') bumpMutationSeq(sql, now);
}

/** Whether a run's study (and interview, for a reading) is still live and unfenced. */
export function liveRunParent(ws: WorkspaceContext, run: RunRow): { kind: 'reading'; number: number } | { kind: 'crossCase' } | null {
  const { sql } = ws;
  if (isFenced(sql, run.study_id, run.interview_id ?? '')) return null;
  if (sql.exec(`SELECT 1 FROM studies WHERE id = ?`, run.study_id).toArray().length === 0) return null;
  if (run.kind === 'crossCase') return { kind: 'crossCase' };
  if (run.interview_id === null) throw new CorruptRecordError('analysis');
  const interview = sql
    .exec<{ number: number | null }>(`SELECT number FROM interviews WHERE id = ? AND study_id = ?`, run.interview_id, run.study_id)
    .toArray()[0];
  if (!interview || interview.number === null) return null;
  return { kind: 'reading', number: interview.number };
}

function passageOfRow(row: PassageRow): Passage {
  if (row.added_by !== null) {
    return {
      id: row.id,
      interviewId: row.interview_id,
      text: row.text,
      source: 'person',
      by: row.added_by,
      span: { turn: row.span_turn as number, start: row.span_start as number, end: row.span_end as number },
      code: row.code_id !== null ? { codeId: row.code_id } : null,
    };
  }
  const code: PassageCode | null = row.code_id !== null
    ? { codeId: row.code_id }
    : row.code_proposed !== null ? { proposed: row.code_proposed } : null;
  return {
    id: row.id,
    interviewId: row.interview_id,
    text: row.text,
    source: 'reading',
    readingId: row.reading_id as string,
    span: row.span_turn !== null && row.span_start !== null && row.span_end !== null
      ? { turn: row.span_turn, start: row.span_start, end: row.span_end }
      : null,
    code,
    modelReason: row.model_reason ?? '',
  };
}

function decisionsForKeys(sql: SqlStorage, keys: readonly string[]): ResearcherDecision[] {
  if (keys.length === 0) return [];
  return sql
    .exec<DecisionRow>(
      `SELECT target_json, change_json, version, author_id, at FROM researcher_decisions
        WHERE target_key IN (SELECT value FROM json_each(?)) ORDER BY at, target_key`,
      JSON.stringify(keys),
    )
    .toArray()
    .map(decisionOf);
}

function storeRunReceipt(
  sql: SqlStorage,
  family: string,
  keyDigest: string,
  fingerprint: string,
  targetId: string,
  disposition: 'accepted' | 'existing',
  result: Record<string, unknown>,
  now: number,
): void {
  sql.exec(
    `INSERT INTO idempotency_receipts
       (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       fingerprint = excluded.fingerprint, target_id = excluded.target_id,
       disposition = excluded.disposition, result_json = excluded.result_json,
       created_at = excluded.created_at, expires_at = excluded.expires_at`,
    family,
    keyDigest,
    fingerprint,
    targetId,
    disposition,
    JSON.stringify(result),
    now,
    now + RECEIPT_TTL_MS,
  );
}

const requestReadingStep = async (
  ws: WorkspaceContext,
  _grant: unknown,
  input: Methods.RequestReadingInput,
  preserveEffort: boolean,
): Promise<ObjectReply<'requestReading'>> => {
  if (
    !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0
    || typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)
    || !isValidCounterList(input.budget?.counters)
    || !isSafeTime(input.now)
    || (input.model !== undefined && !isModelChoiceInput(input.model, preserveEffort))
  ) {
    return { status: 'invalid' };
  }
  const { sql } = ws;
  const interview = sql
    .exec<{ id: string; study_id: string; study_revision: number | null }>(
      `SELECT id, study_id, study_revision FROM interviews WHERE id = ? AND number IS NOT NULL`,
      input.interviewId,
    )
    .toArray()[0];
  if (!interview || isFenced(sql, interview.study_id, interview.id)) return { status: 'not-found' };
  const transcript = transcriptOf(ws, interview.id);
  if (!transcript) return { status: 'not-found' };
  if (transcript.kind === 'unreadable') return { status: 'invalid' };
  const found = readStudyWithCurrent(ws, interview.study_id);
  if (!found?.current) return { status: 'not-found' };

  const chosenModel = input.model ? sanitizeModelChoice(input.model, preserveEffort) : found.current.protocol.models.reading;
  const keyDigest = `${interview.id}:${input.idempotencyKey}`;
  const fingerprint = input.model === undefined
    ? String(input.expectedGeneration)
    : preserveEffort && input.model.effort !== undefined
      ? canonicalJson([input.expectedGeneration, chosenModel])
      : `${input.expectedGeneration}:${chosenModel.provider}:${chosenModel.model}`;
  const receipt = sql
    .exec<RetryReceiptRow>(
      `SELECT fingerprint, target_id, disposition, result_json, expires_at FROM idempotency_receipts
        WHERE operation_family = ? AND key_digest = ?`,
      READING_RECEIPT_FAMILY,
      keyDigest,
    )
    .toArray()[0];
  if (receipt && receipt.expires_at > input.now && receipt.disposition !== 'deleted') {
    if (receipt.target_id !== interview.id || receipt.fingerprint !== fingerprint || !receipt.result_json) {
      return { status: 'invalid' };
    }
    const recorded = JSON.parse(receipt.result_json) as { runId: string; generation: number };
    if (readRun(sql, recorded.runId)) {
      await restoreLostWakeUp(ws);
      return { status: receipt.disposition === 'existing' ? 'existing' : 'accepted', runId: recorded.runId, generation: recorded.generation };
    }
  }

  const runs = sql
    .exec<{ id: string; generation: number; spec_revision: number; state: Methods.RunState; model_json: string }>(
      `SELECT id, generation, spec_revision, state, model_json FROM analysis_runs WHERE interview_id = ? AND kind = 'reading' ORDER BY generation DESC`,
      interview.id,
    )
    .toArray();
  const currentGeneration = runs[0]?.generation ?? 0;
  const active = runs.find((run) => isNonterminalJobState(run.state));
  if (active) {
    if (input.expectedGeneration === active.generation || input.expectedGeneration === active.generation - 1) {
      const activeModel = readStoredRunModel(active.model_json);
      if (!activeModel || !sameModelAndEffort(activeModel, chosenModel)) return { status: 'state-changed' };
      const activeRevision =
        active.spec_revision === found.study.revision
          ? found.current
          : readStoredRevision(ws, interview.study_id, active.spec_revision);
      const sameSpec =
        active.spec_revision === found.study.revision
        || (
          activeRevision !== null
          && sameAnalysisProtocol(
            extractAnalysisProtocol(activeRevision.protocol),
            extractAnalysisProtocol(found.current.protocol),
          )
          && activeRevision.protocol.researchQuestion.trim() === found.current.protocol.researchQuestion.trim()
        );
      if (!sameSpec) return { status: 'state-changed' };
      storeRunReceipt(sql, READING_RECEIPT_FAMILY, keyDigest, fingerprint, interview.id, 'existing', { runId: active.id, generation: active.generation }, input.now);
      await restoreLostWakeUp(ws);
      return { status: 'existing', runId: active.id, generation: active.generation };
    }
    return { status: 'state-changed' };
  }
  if (input.expectedGeneration !== currentGeneration) return { status: 'state-changed' };

  const generation = currentGeneration + 1;
  if (!Number.isSafeInteger(generation)) return { status: 'unavailable' };
  const charged = chargeBudgetWindows(ws, input.budget.counters, input.now);
  if (charged.status === 'corrupt') {
    logCorrupt('retry');
    return { status: 'unavailable' };
  }
  if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };

  const meta = readMeta(sql);
  if (!meta) return { status: 'unavailable' };
  const collectionRevision = transcript.kind === 'turns'
    ? transcript.revision
    : transcript.kind === 'imported'
      ? null
      : isRevision(interview.study_revision)
        ? interview.study_revision
        : isRevision(transcript.record.studyRevision)
          ? transcript.record.studyRevision
          : null;
  const runId = crypto.randomUUID();
  sql.exec(
    `INSERT INTO analysis_runs (
       id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
       recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at
     ) VALUES (?, 'reading', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'unsent', 0, ?)`,
    runId,
    interview.study_id,
    interview.id,
    generation,
    found.study.revision,
    collectionRevision,
    JSON.stringify(chosenModel),
    meta.activatedEpoch,
    input.now,
    input.now,
    input.now,
  );
  sql.exec(`INSERT INTO run_sources (run_id, ord, interview_id) VALUES (?, 0, ?)`, runId, interview.id);
  storeRunReceipt(sql, READING_RECEIPT_FAMILY, keyDigest, fingerprint, interview.id, 'accepted', { runId, generation }, input.now);
  bumpMutationSeq(sql, input.now);
  await armAlarmNoLaterThan(ws.storage, input.now);
  return { status: 'accepted', runId, generation };
};

export const requestReading: ResearcherStep<'requestReading'> = (ws, grant, input) =>
  requestReadingStep(ws, grant, input, false);

export const requestReadingV9: ResearcherStep<'requestReading'> = (ws, grant, input) =>
  requestReadingStep(ws, grant, input, true);

const requestCrossCaseStep = async (
  ws: WorkspaceContext,
  _grant: unknown,
  input: Methods.RequestCrossCaseInput,
  preserveEffort: boolean,
): Promise<ObjectReply<'requestCrossCase'>> => {
  if (
    !Array.isArray(input.interviewIds)
    || !input.interviewIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200)
    || typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)
    || !isValidCounterList(input.budget?.counters)
    || !isSafeTime(input.now)
    || (input.model !== undefined && !isModelChoiceInput(input.model, preserveEffort))
    || (input.readingModel !== undefined && !isModelChoiceInput(input.readingModel, preserveEffort))
  ) {
    return { status: 'invalid' };
  }
  const wantedIds = [...new Set(input.interviewIds)];
  const groups = input.groups === undefined ? undefined : normalizeComparisonGroups(input.groups, wantedIds) ?? undefined;
  if (input.groups !== undefined && !groups) return { status: 'invalid' };

  const { sql } = ws;
  const found = readStudyWithCurrent(ws, input.studyId);
  if (!found?.current || isFenced(sql, input.studyId, '')) return { status: 'not-found' };

  const chosenModel = input.model ? sanitizeModelChoice(input.model, preserveEffort) : found.current.protocol.models.crossCase;
  const chosenReadingModel = input.readingModel ? sanitizeModelChoice(input.readingModel, preserveEffort) : undefined;
  const keyDigest = `${input.studyId}:${input.idempotencyKey}`;
  const fingerprint = groups === undefined && chosenReadingModel === undefined && input.model === undefined
    ? JSON.stringify([...wantedIds].sort())
    : canonicalJson({
        wantedIds: [...wantedIds].sort(),
        groups: groups ?? null,
        readingModel: chosenReadingModel ?? null,
        model: input.model ? chosenModel : null,
      });
  const receipt = sql
    .exec<RetryReceiptRow>(
      `SELECT fingerprint, target_id, disposition, result_json, expires_at FROM idempotency_receipts
        WHERE operation_family = ? AND key_digest = ?`,
      CROSS_CASE_RECEIPT_FAMILY,
      keyDigest,
    )
    .toArray()[0];
  if (receipt && receipt.expires_at > input.now && receipt.disposition !== 'deleted') {
    if (receipt.target_id !== input.studyId || receipt.fingerprint !== fingerprint || !receipt.result_json) {
      return { status: 'invalid' };
    }
    const recorded = JSON.parse(receipt.result_json) as { runId: string };
    const recordedRun = readRun(sql, recorded.runId);
    if (recordedRun && recordedRun.state !== 'cancelled') {
      await restoreLostWakeUp(ws);
      return { status: receipt.disposition === 'existing' ? 'existing' : 'accepted', runId: recorded.runId };
    }
  }

  if (wantedIds.length === 0) return { status: 'empty' };
  const interviews = sql
    .exec<{ id: string; number: number }>(
      `SELECT id, number FROM interviews
        WHERE study_id = ? AND number IS NOT NULL AND id IN (SELECT value FROM json_each(?))
        ORDER BY number ASC`,
      input.studyId,
      JSON.stringify(wantedIds),
    )
    .toArray();
  if (interviews.length !== wantedIds.length || interviews.some((row) => isFenced(sql, input.studyId, row.id))) {
    return { status: 'not-found' };
  }

  const perInterview: Array<{ interviewId: string; passages: ReturnType<typeof effectivePassages> }> = [];
  const unreadIds: string[] = [];
  let totalPassages = 0;
  for (const interview of interviews) {
    const completedReadings = sql
      .exec<{ id: string; generation: number | null; model_json: string }>(
        `SELECT rd.id, r.generation, r.model_json
           FROM readings rd
           JOIN analysis_runs r ON r.id = rd.run_id
          WHERE rd.interview_id = ? AND r.state = 'complete'
          ORDER BY r.generation ASC`,
        interview.id,
      )
      .toArray()
      .map((row) => {
        const model = readStoredRunModel(row.model_json);
        return {
          id: row.id,
          ...(row.generation !== null ? { generation: row.generation } : {}),
          state: 'complete',
          ...(model ? { model } : {}),
        };
      });
    const pinnedReading = selectPinnedReading(completedReadings, chosenReadingModel ?? null);
    const rawPassages = sql
      .exec<PassageRow>(
        `SELECT ${PASSAGE_COLUMNS} FROM passages
          WHERE interview_id = ?
          ORDER BY COALESCE(span_turn, 2147483647), COALESCE(span_start, 0), id`,
        interview.id,
      )
      .toArray()
      .map(passageOfRow);
    const allModelPassages = rawPassages.filter((passage): passage is ModelPassage => passage.source === 'reading');
    const pinnedPassages = pinnedReading ? allModelPassages.filter((passage) => passage.readingId === pinnedReading.id) : [];
    const people = rawPassages.filter((passage): passage is PersonPassage => passage.source === 'person');
    const decisions = decisionsForKeys(sql, rawPassages.map((passage) => targetKey({ kind: 'passage', passageId: passage.id })));
    const effective = effectivePassages(pinnedPassages, people, decisions, allModelPassages);
    if (chosenReadingModel !== undefined && pinnedReading === null && effective.length === 0) {
      unreadIds.push(interview.id);
    }
    totalPassages += effective.length;
    perInterview.push({ interviewId: interview.id, passages: effective });
  }
  if (unreadIds.length > 0) return { status: 'unread-by-model', interviewIds: unreadIds };
  if (totalPassages === 0) return { status: 'empty' };

  const groupIndexByInterview = new Map<string, number>();
  if (groups) {
    groups.forEach((group, index) => {
      for (const id of group.interviewIds) groupIndexByInterview.set(id, index);
    });
  }
  const blocks: Array<{ entries: typeof perInterview; group: ComparisonGroup | null }> = groups
    ? groups.map((group, index) => ({
        group,
        entries: perInterview.filter((entry) => groupIndexByInterview.get(entry.interviewId) === index),
      }))
    : [{ entries: perInterview, group: null }];

  const plannedSources: Array<{
    interview_id: string;
    passage_id: string | null;
    text: string | null;
    code_id: string | null;
    code_proposed: string | null;
  }> = [];
  const storedGroups: StoredRunGroup[] | undefined = groups ? [] : undefined;
  for (const block of blocks) {
    const firstOrd = plannedSources.length;
    for (const entry of block.entries) {
      if (entry.passages.length === 0) {
        plannedSources.push({
          interview_id: entry.interviewId,
          passage_id: null,
          text: null,
          code_id: null,
          code_proposed: null,
        });
        continue;
      }
      for (const passage of entry.passages) {
        plannedSources.push({
          interview_id: entry.interviewId,
          passage_id: passage.id,
          text: passage.text,
          code_id: passage.code && 'codeId' in passage.code ? passage.code.codeId : null,
          code_proposed: passage.code && 'proposed' in passage.code ? passage.code.proposed : null,
        });
      }
    }
    if (block.group && storedGroups) {
      storedGroups.push({
        id: block.group.id,
        label: block.group.label,
        firstOrd,
        originalCount: block.group.interviewIds.length,
      });
    }
  }

  const active = sql
    .exec<{ id: string; spec_revision: number; model_json: string }>(
      `SELECT id, spec_revision, model_json FROM analysis_runs
        WHERE study_id = ? AND kind = 'crossCase' AND state IN ('pending', 'claimed', 'started')
        ORDER BY allocated_at DESC LIMIT 1`,
      input.studyId,
    )
    .toArray()[0];
  if (active) {
    const activeSources = sql
      .exec<{
        interview_id: string;
        passage_id: string | null;
        text: string | null;
        code_id: string | null;
        code_proposed: string | null;
      }>(
        `SELECT interview_id, passage_id, text, code_id, code_proposed
           FROM run_sources WHERE run_id = ? ORDER BY ord ASC`,
        active.id,
      )
      .toArray();
    const activeModel = readStoredRunModel(active.model_json) ?? null;
    const activeGroups = runStoredGroups(active.model_json);
    const activeReadingModel = runReadingModel(active.model_json);
    const activeRevision =
      active.spec_revision === found.study.revision
        ? found.current
        : readStoredRevision(ws, input.studyId, active.spec_revision);
    const sameSpec =
      active.spec_revision === found.study.revision
      || (
        activeRevision !== null
        && activeRevision.protocol.researchQuestion === found.current.protocol.researchQuestion
        && sameAnalysisProtocol(
          extractAnalysisProtocol(activeRevision.protocol),
          extractAnalysisProtocol(found.current.protocol),
        )
      );
    const sameInput =
      sameSpec
      && activeModel !== null && sameModelAndEffort(activeModel, chosenModel)
      && sameOptionalModelChoice(activeReadingModel, chosenReadingModel)
      && canonicalJson(activeGroups ?? null) === canonicalJson(storedGroups ?? null)
      && activeSources.length === plannedSources.length
      && activeSources.every((row, index) => {
        const expected = plannedSources[index];
        return (
          row.interview_id === expected.interview_id
          && row.passage_id === expected.passage_id
          && row.text === expected.text
          && row.code_id === expected.code_id
          && row.code_proposed === expected.code_proposed
        );
      });
    await restoreLostWakeUp(ws);
    if (!sameInput) {
      return { status: 'busy' };
    }
    storeRunReceipt(sql, CROSS_CASE_RECEIPT_FAMILY, keyDigest, fingerprint, input.studyId, 'existing', { runId: active.id }, input.now);
    return { status: 'existing', runId: active.id };
  }

  const charged = chargeBudgetWindows(ws, input.budget.counters, input.now);
  if (charged.status === 'corrupt') {
    logCorrupt('retry');
    return { status: 'unavailable' };
  }
  if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };

  const meta = readMeta(sql);
  if (!meta) return { status: 'unavailable' };
  const runId = crypto.randomUUID();
  sql.exec(
    `INSERT INTO analysis_runs (
       id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
       recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at
     ) VALUES (?, 'crossCase', ?, NULL, NULL, ?, NULL, ?, ?, 'pending', ?, ?, 'unsent', 0, ?)`,
    runId,
    input.studyId,
    found.study.revision,
    JSON.stringify({
      ...chosenModel,
      sourceInterviews: interviews.length,
      deletedInterviews: 0,
      ...(chosenReadingModel !== undefined ? { readingModel: chosenReadingModel } : {}),
      ...(storedGroups !== undefined ? { groups: storedGroups } : {}),
    }),
    meta.activatedEpoch,
    input.now,
    input.now,
    input.now,
  );
  plannedSources.forEach((source, ord) => {
    sql.exec(
      `INSERT INTO run_sources (run_id, ord, interview_id, passage_id, text, code_id, code_proposed)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      runId,
      ord,
      source.interview_id,
      source.passage_id,
      source.text,
      source.code_id,
      source.code_proposed,
    );
  });
  storeRunReceipt(sql, CROSS_CASE_RECEIPT_FAMILY, keyDigest, fingerprint, input.studyId, 'accepted', { runId }, input.now);
  bumpMutationSeq(sql, input.now);
  await armAlarmNoLaterThan(ws.storage, input.now);
  return { status: 'accepted', runId };
};

export const requestCrossCase: ResearcherStep<'requestCrossCase'> = (ws, grant, input) =>
  requestCrossCaseStep(ws, grant, input, false);

export const requestCrossCaseV9: ResearcherStep<'requestCrossCase'> = (ws, grant, input) =>
  requestCrossCaseStep(ws, grant, input, true);

export const listReadings: ResearcherStep<'listReadings'> = (ws, _grant, input) => {
  const { sql } = ws;
  const interview = sql
    .exec<{ id: string; study_id: string }>(`SELECT id, study_id FROM interviews WHERE id = ?`, input.interviewId)
    .toArray()[0];
  if (!interview || isFenced(sql, interview.study_id, interview.id)) return { status: 'not-found' };

  const readings = sql
    .exec<{
      run_id: string;
      reading_id: string | null;
      summary: string | null;
      generation: number;
      spec_revision: number;
      state: Methods.RunState;
      model_json: string;
      terminal_at: number | null;
      terminal_receipt_json: string | null;
    }>(
      `SELECT r.id AS run_id, rd.id AS reading_id, rd.summary, r.generation, r.spec_revision, r.state,
              r.model_json, r.terminal_at, r.terminal_receipt_json
         FROM analysis_runs r
         LEFT JOIN readings rd ON rd.run_id = r.id
        WHERE r.interview_id = ? AND r.kind = 'reading'
        ORDER BY r.generation ASC`,
      interview.id,
    )
    .toArray()
    .map((row) => {
      const model = readStoredRunModel(row.model_json);
      return {
        id: row.reading_id ?? row.run_id,
        interviewId: interview.id,
        runId: row.run_id,
        summary: row.summary ?? null,
        generation: row.generation,
        specRevision: row.spec_revision,
        state: row.state,
        ...(model ? { model } : {}),
        execution: row.state === 'complete' ? receiptExecution(row.terminal_receipt_json) : null,
        completedAt: row.state === 'complete' ? row.terminal_at : null,
      };
    });

  const passages = sql
    .exec<PassageRow>(
      `SELECT ${PASSAGE_COLUMNS} FROM passages
        WHERE interview_id = ?
        ORDER BY COALESCE(span_turn, 2147483647), COALESCE(span_start, 0), id`,
      interview.id,
    )
    .toArray()
    .map(passageOfRow);

  const decisions = decisionsForKeys(sql, passages.map((passage) => targetKey({ kind: 'passage', passageId: passage.id })));
  const personIds = [
    ...passages.flatMap((passage) => (passage.source === 'person' ? [passage.by] : [])),
    ...decisions.map((decision) => decision.by),
  ];
  return {
    status: 'readings',
    readings,
    passages,
    decisions,
    people: peopleByIds(ws, personIds),
  };
};

export const listCrossCaseReadings: ResearcherStep<'listCrossCaseReadings'> = (ws, _grant, input) => {
  const { sql } = ws;
  if (sql.exec(`SELECT 1 FROM studies WHERE id = ?`, input.studyId).toArray().length === 0 || isFenced(sql, input.studyId, '')) {
    return { status: 'not-found' };
  }

  const completedRows = sql
    .exec<{
      id: string;
      study_id: string;
      run_id: string;
      reading_json: string;
      has_run: number;
      spec_revision: number | null;
      model_json: string | null;
      terminal_at: number | null;
      terminal_receipt_json: string | null;
    }>(
      `SELECT c.id, c.study_id, c.run_id, c.reading_json,
              CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS has_run,
              r.spec_revision, r.model_json, r.terminal_at, r.terminal_receipt_json
         FROM cross_case_readings c
         LEFT JOIN analysis_runs r ON r.id = c.run_id
        WHERE c.study_id = ?
        ORDER BY COALESCE(r.allocated_at, 0) ASC, c.id ASC`,
      input.studyId,
    )
    .toArray();

  const decisionKeys = new Set<string>();
  const readings: Methods.CrossCaseView[] = completedRows.map((row) => {
    const raw = JSON.parse(row.reading_json) as CrossCaseReading;
    const sourceRows = sql
      .exec<{
        ord: number;
        interview_id: string;
        passage_id: string | null;
        text: string | null;
        code_id: string | null;
        code_proposed: string | null;
        span_turn: number | null;
      }>(
        `SELECT s.ord, s.interview_id, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn
           FROM run_sources s
           LEFT JOIN passages p ON p.id = s.passage_id AND p.interview_id = s.interview_id
          WHERE s.run_id = ? ORDER BY s.ord ASC`,
        row.run_id,
      )
      .toArray();
    const byInterview = new Map<string, string[]>();
    const passages: Methods.CrossCaseSourcePassage[] = [];
    for (const source of sourceRows) {
      let ids = byInterview.get(source.interview_id);
      if (!ids) {
        ids = [];
        byInterview.set(source.interview_id, ids);
      }
      if (source.passage_id !== null && source.text !== null) {
        ids.push(source.passage_id);
        decisionKeys.add(targetKey({ kind: 'passage', passageId: source.passage_id }));
        const code: PassageCode | null = source.code_id !== null
          ? { codeId: source.code_id }
          : source.code_proposed !== null ? { proposed: source.code_proposed } : null;
        passages.push({
          id: source.passage_id,
          interviewId: source.interview_id,
          text: source.text,
          code,
          located: source.span_turn !== null,
        });
      }
    }
    const sources: RunSource[] = [...byInterview.entries()].map(([interviewId, passageIds]) => ({ interviewId, passageIds }));
    const livePassageIds = new Set(passages.map((entry) => entry.id));
    const filterIds = (ids: readonly string[]) => (row.has_run === 1 ? ids.filter((id) => livePassageIds.has(id)) : [...ids]);
    const reading: CrossCaseReading = {
      ...raw,
      patterns: raw.patterns.map((pattern) => {
        decisionKeys.add(targetKey({ kind: 'pattern', crossCaseId: row.id, patternId: pattern.id }));
        return {
          ...pattern,
          supporting: filterIds(pattern.supporting),
          challenging: filterIds(pattern.challenging),
        };
      }),
      divergences: raw.divergences.map((divergence) => ({
        ...divergence,
        positions: divergence.positions.map((position) => ({
          ...position,
          passages: filterIds(position.passages),
        })),
      })),
    };
    const model = readStoredRunModel(row.model_json);
    const readingModel = runReadingModel(row.model_json);
    const storedGroups = runStoredGroups(row.model_json);
    const groupedIds = storedGroups ? groupedInterviewIds(storedGroups, sourceRows) : undefined;
    return {
      reading,
      sources,
      passages,
      specRevision: row.spec_revision ?? 1,
      ...(model ? { model } : {}),
      ...(readingModel ? { readingModel } : {}),
      ...(storedGroups && groupedIds
        ? {
            groups: storedGroups.map((group, index) => ({
              id: group.id,
              label: group.label,
              interviewIds: groupedIds[index],
              originalCount: group.originalCount,
            })),
          }
        : {}),
      execution: receiptExecution(row.terminal_receipt_json),
      completedAt: row.terminal_at,
      deletedInterviews: deletedInterviewsOf(row.model_json, sources.length),
    };
  });

  const runs: Methods.CrossCaseRunStatus[] = sql
    .exec<{
      id: string;
      spec_revision: number;
      state: Exclude<Methods.RunState, 'complete'>;
      allocated_at: number;
      model_json: string;
    }>(
      `SELECT id, spec_revision, state, allocated_at, model_json FROM analysis_runs
        WHERE study_id = ? AND kind = 'crossCase' AND state != 'complete'
        ORDER BY allocated_at ASC, id ASC`,
      input.studyId,
    )
    .toArray()
    .map((row) => {
      const model = readStoredRunModel(row.model_json);
      const readingModel = runReadingModel(row.model_json);
      const storedGroups = runStoredGroups(row.model_json);
      return {
        runId: row.id,
        specRevision: row.spec_revision,
        state: row.state,
        allocatedAt: row.allocated_at,
        ...(model ? { model } : {}),
        ...(readingModel ? { readingModel } : {}),
        ...(storedGroups
          ? { groups: storedGroups.map(({ id, label, originalCount }) => ({ id, label, originalCount })) }
          : {}),
      };
    });

  const decisions = decisionsForKeys(sql, [...decisionKeys]);
  return {
    status: 'cross-case-readings',
    readings,
    runs,
    decisions,
    people: peopleByIds(ws, decisions.map((decision) => decision.by)),
  };
};

// ---------- 6.0 Queue consumer RPCs ----------

function validRunFence(input: unknown): input is Methods.RunFence {
  if (!isPlainObject(input)) return false;
  return typeof input.runId === 'string' && RUN_ID.test(input.runId)
    && typeof input.recoveryEpoch === 'string' && input.recoveryEpoch.length > 0 && input.recoveryEpoch.length <= 128
    && typeof input.claimNonce === 'string' && RUN_NONCE.test(input.claimNonce)
    && isSafeTime(input.now);
}

function gateRun(
  ws: WorkspaceContext,
  recoveryEpoch: string,
  operation: OperationClass,
): { ok: true; meta: WorkspaceMeta } | { ok: false; reply: Methods.Held | { status: 'stale' } } {
  const gated = gate(ws, operation);
  if (!gated.ok) {
    return {
      ok: false,
      reply: gated.reason === 'recovery-epoch-mismatch' ? { status: 'stale' } : { status: 'held', reason: gated.reason },
    };
  }
  if (recoveryEpoch !== gated.meta.activatedEpoch) return { ok: false, reply: { status: 'stale' } };
  return { ok: true, meta: gated.meta };
}

function buildRunInput(ws: WorkspaceContext, run: RunRow, parent: NonNullable<ReturnType<typeof liveRunParent>>): Methods.RunInput | 'cancelled' {
  const stored = readStoredRevision(ws, run.study_id, run.spec_revision);
  if (!stored) throw new CorruptRecordError('analysis');
  const rawModel = parseRunModel(run.model_json);
  const specModel = run.kind === 'reading' ? stored.protocol.models.reading : stored.protocol.models.crossCase;
  const model: ModelChoice =
    rawModel.effort === undefined && sameModelChoice(rawModel, specModel) && specModel.effort !== undefined
      ? { ...rawModel, effort: specModel.effort }
      : rawModel;
  const protocol: StudyProtocol = {
    ...stored.protocol,
    models: {
      ...stored.protocol.models,
      ...(run.kind === 'reading' ? { reading: model } : { crossCase: model }),
    },
  };
  if (parent.kind === 'reading') {
    if (run.interview_id === null || run.generation === null) throw new CorruptRecordError('analysis');
    const transcript = transcriptOf(ws, run.interview_id);
    if (!transcript || transcript.kind === 'unreadable') throw new CorruptRecordError('record');
    return {
      kind: 'reading',
      protocol,
      interviewId: run.interview_id,
      number: parent.number,
      generation: run.generation,
      transcript: positionsOf(transcript),
    };
  }
  const sourceRows = ws.sql
    .exec<{
      ord: number;
      interview_id: string;
      number: number;
      passage_id: string | null;
      text: string | null;
      code_id: string | null;
      code_proposed: string | null;
      span_turn: number | null;
    }>(
      `SELECT s.ord, s.interview_id, i.number, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn
         FROM run_sources s
         JOIN interviews i ON i.id = s.interview_id AND i.study_id = ?
         LEFT JOIN passages p ON p.id = s.passage_id AND p.interview_id = s.interview_id
        WHERE s.run_id = ? AND i.number IS NOT NULL
        ORDER BY s.ord ASC`,
      run.study_id,
      run.id,
    )
    .toArray();
  const byInterview = new Map<string, { number: number; passages: InterviewPassages['passages'][number][] }>();
  let passageCount = 0;
  for (const row of sourceRows) {
    let entry = byInterview.get(row.interview_id);
    if (!entry) {
      entry = { number: row.number, passages: [] };
      byInterview.set(row.interview_id, entry);
    }
    if (row.passage_id !== null && row.text !== null) {
      const code: PassageCode | null = row.code_id !== null
        ? { codeId: row.code_id }
        : row.code_proposed !== null ? { proposed: row.code_proposed } : null;
      entry.passages.push({
        id: row.passage_id,
        text: row.text,
        code,
        located: row.span_turn !== null,
      });
      passageCount += 1;
    }
  }
  if (passageCount === 0) return 'cancelled';
  const interviews: InterviewPassages[] = [...byInterview.entries()].map(([interviewId, entry]) => ({
    interviewId,
    number: entry.number,
    passages: entry.passages,
  }));
  const storedGroups = runStoredGroups(run.model_json);
  const readingModel = runReadingModel(run.model_json);
  const numberById = new Map(interviews.map((entry) => [entry.interviewId, entry.number]));
  const groupedIds = storedGroups ? groupedInterviewIds(storedGroups, sourceRows) : undefined;
  return {
    kind: 'crossCase',
    protocol,
    studyId: run.study_id,
    interviews,
    ...(storedGroups && groupedIds
      ? {
          groups: storedGroups.map((group, index) => ({
            id: group.id,
            label: group.label,
            interviewNumbers: groupedIds[index].flatMap((id) => {
              const number = numberById.get(id);
              return number === undefined ? [] : [number];
            }),
          })),
        }
      : {}),
    ...(readingModel ? { readingModel } : {}),
  };
}

export const claimRun: OpenStep<'claimRun'> = async (ws, input) => {
  if (!validRunFence(input)) return { status: 'invalid' };
  const gated = gateRun(ws, input.recoveryEpoch, METHODS.claimRun.operationClass);
  if (!gated.ok) return gated.reply;
  recordConsumerContact(ws);
  const now = objectNow();
  const { sql } = ws;
  try {
    return await ws.storage.transaction(async (): Promise<Methods.ClaimRunReply> => {
      const run = readRun(sql, input.runId);
      if (!run) return wasRunCancelled(sql, input.runId) ? { status: 'cancelled' } : { status: 'not-found' };
      if (run.recovery_epoch !== input.recoveryEpoch) return { status: 'stale' };
      switch (run.state) {
        case 'complete':
        case 'failed':
        case 'recovery-required':
          return { status: 'terminal' };
        case 'cancelled':
          return { status: 'cancelled' };
        case 'started':
          return { status: 'busy' };
        case 'claimed':
        case 'pending':
          break;
      }
      if (input.supportsGroups !== true && runStoredGroups(run.model_json) !== undefined) {
        return { status: 'unavailable' };
      }
      const parent = liveRunParent(ws, run);
      if (!parent) {
        removeOrphanedRun(sql, run, now);
        return { status: 'cancelled' };
      }
      const runInput = buildRunInput(ws, run, parent);
      if (runInput === 'cancelled') {
        settleRunTerminal(sql, run, { state: 'cancelled' }, null, now);
        return { status: 'cancelled' };
      }
      const effectiveEffort =
        (runInput.kind === 'reading'
          ? runInput.protocol.models.reading.effort
          : runInput.protocol.models.crossCase.effort) ?? ANALYSIS_EFFORT;
      if (input.supportsEffort !== true && effectiveEffort !== ANALYSIS_EFFORT) {
        return { status: 'unavailable' };
      }
      if (run.state === 'claimed') {
        if (run.claim_nonce !== input.claimNonce || run.claim_expires_at === null) return { status: 'busy' };
        return { status: 'claimed', replayed: true, leaseExpiresAt: run.claim_expires_at, input: runInput };
      }
      if (now - run.allocated_at >= ANALYSIS_MAX_PRESTART_AGE_MS) {
        settleRunTerminal(sql, run, { state: 'failed', failureKind: 'provider' }, null, now);
        logJobEvent({ operation: 'claim', reason: 'dispatch-exhausted' });
        return { status: 'terminal' };
      }
      const leaseExpiresAt = now + ANALYSIS_CLAIM_LEASE_MS;
      sql.exec(
        `UPDATE analysis_runs
            SET state = 'claimed', claim_nonce = ?, claimed_at = ?, claim_expires_at = ?,
                next_due_at = ?, updated_at = ?
          WHERE id = ?`,
        input.claimNonce,
        now,
        leaseExpiresAt,
        leaseExpiresAt,
        now,
        run.id,
      );
      bumpMutationSeq(sql, now);
      await armAlarmNoLaterThan(ws.storage, leaseExpiresAt);
      return { status: 'claimed', replayed: false, leaseExpiresAt, input: runInput };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('claim');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
};

export const startRun: OpenStep<'startRun'> = async (ws, input) => {
  if (!validRunFence(input) || !Number.isSafeInteger(input.requiredRemainingMs) || input.requiredRemainingMs <= 0) {
    return { status: 'invalid' };
  }
  const gated = gateRun(ws, input.recoveryEpoch, METHODS.startRun.operationClass);
  if (!gated.ok) return gated.reply;
  recordConsumerContact(ws);
  const now = objectNow();
  const { sql } = ws;
  try {
    return await ws.storage.transaction(async (): Promise<Methods.StartRunReply> => {
      const run = readRun(sql, input.runId);
      if (!run || run.recovery_epoch !== input.recoveryEpoch || run.state === 'cancelled') return { status: 'stale' };
      const parent = liveRunParent(ws, run);
      if (!parent) {
        removeOrphanedRun(sql, run, now);
        return { status: 'stale' };
      }
      if ((run.state !== 'claimed' && run.state !== 'started') || run.claim_nonce !== input.claimNonce || run.claim_expires_at === null) {
        return { status: 'stale' };
      }
      if (run.kind === 'crossCase' && buildRunInput(ws, run, parent) === 'cancelled') {
        settleRunTerminal(sql, run, { state: 'cancelled' }, null, now);
        return { status: 'stale' };
      }
      if (run.claim_expires_at - now < input.requiredRemainingMs) return { status: 'lease-expired' };
      if (run.state === 'started') {
        return { status: 'started', replayed: true, leaseExpiresAt: run.claim_expires_at };
      }
      if (now - run.allocated_at >= ANALYSIS_MAX_PRESTART_AGE_MS) {
        settleRunTerminal(sql, run, { state: 'failed', failureKind: 'provider' }, null, now);
        logJobEvent({ operation: 'start', reason: 'dispatch-exhausted' });
        return { status: 'stale' };
      }
      sql.exec(
        `UPDATE analysis_runs SET state = 'started', started_at = ?, updated_at = ? WHERE id = ?`,
        now,
        now,
        run.id,
      );
      await armAlarmNoLaterThan(ws.storage, run.claim_expires_at);
      return { status: 'started', replayed: false, leaseExpiresAt: run.claim_expires_at };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('start');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
};

function isValidExecution(value: unknown): value is Execution {
  if (!isPlainObject(value)) return false;
  return typeof value.release === 'string' && value.release.length > 0 && value.release.length <= 200
    && (value.model === null || validBoundedText(value.model))
    && (value.routedProvider === null || validBoundedText(value.routedProvider));
}

function isValidRunOutcome(outcome: unknown): outcome is Methods.RunOutcome {
  if (!isPlainObject(outcome) || typeof outcome.kind !== 'string') return false;
  if (outcome.kind === 'uncertain') return true;
  if (outcome.kind === 'failed') {
    return typeof outcome.failureKind === 'string'
      && (RUN_FAILURE_KINDS as readonly string[]).includes(outcome.failureKind);
  }
  if (outcome.kind === 'reading') {
    if (!isPlainObject(outcome.reading) || !isValidExecution(outcome.execution)) return false;
    const { summary, passages } = outcome.reading;
    if (summary !== null && typeof summary !== 'string') return false;
    return Array.isArray(passages) && passages.every((entry) => {
      if (!isPlainObject(entry) || entry.source !== 'reading' || typeof entry.text !== 'string' || typeof entry.modelReason !== 'string') return false;
      const span = entry.span;
      const validSpan = span === null || (
        isPlainObject(span)
        && Number.isInteger(span.turn) && (span.turn as number) >= 1
        && Number.isInteger(span.start) && (span.start as number) >= 0
        && Number.isInteger(span.end) && (span.end as number) > (span.start as number)
      );
      if (!validSpan) return false;
      const code = entry.code;
      return code === null || (isPlainObject(code) && (
        (typeof code.codeId === 'string' && !('proposed' in code))
        || (typeof code.proposed === 'string' && !('codeId' in code))
      ));
    });
  }
  if (outcome.kind === 'crossCase') {
    if (!isPlainObject(outcome.reading) || !isValidExecution(outcome.execution)) return false;
    const { patterns, divergences, limitations } = outcome.reading;
    return Array.isArray(patterns) && Array.isArray(divergences) && Array.isArray(limitations);
  }
  return false;
}

export const settleRun: OpenStep<'settleRun'> = async (ws, input) => {
  if (!validRunFence(input) || !isValidRunOutcome(input.outcome)) return { status: 'invalid' };
  const gated = gateRun(ws, input.recoveryEpoch, METHODS.settleRun.operationClass);
  if (!gated.ok) return gated.reply;
  recordConsumerContact(ws);
  const now = objectNow();
  const { sql } = ws;
  try {
    return ws.storage.transactionSync((): Methods.SettleRunReply => {
      const run = readRun(sql, input.runId);
      // A run removed by deleteInterview or deleteStudy settles as a fenced no-op with zero writes.
      if (!run || run.recovery_epoch !== input.recoveryEpoch || run.state === 'cancelled') return { status: 'stale' };
      if (!liveRunParent(ws, run)) {
        removeOrphanedRun(sql, run, now);
        return { status: 'stale' };
      }
      if (run.state === 'complete' || run.state === 'failed' || run.state === 'recovery-required') {
        return runReceiptNonce(run) === input.claimNonce
          ? { status: 'written', replayed: true }
          : { status: 'stale' };
      }
      if (run.claim_nonce !== input.claimNonce || run.claim_expires_at === null) return { status: 'stale' };
      const { outcome } = input;
      if ((outcome.kind === 'reading' || outcome.kind === 'crossCase') && outcome.kind !== run.kind) {
        return { status: 'invalid' };
      }
      const startedRequired = outcome.kind !== 'failed';
      if (startedRequired ? run.state !== 'started' : run.state !== 'claimed' && run.state !== 'started') {
        return { status: 'stale' };
      }
      if (now >= run.claim_expires_at) return { status: 'lease-expired' };

      if (outcome.kind === 'failed') {
        settleRunTerminal(sql, run, { state: 'failed', failureKind: outcome.failureKind }, input.claimNonce, now);
        return { status: 'written', replayed: false };
      }
      if (outcome.kind === 'uncertain') {
        settleRunTerminal(sql, run, { state: 'recovery-required' }, input.claimNonce, now);
        return { status: 'written', replayed: false };
      }

      if (outcome.kind === 'reading') {
        if (run.interview_id === null) throw new CorruptRecordError('analysis');
        if (utf8Bytes(JSON.stringify(outcome.reading)) > MAX_ROW_BYTES) {
          settleRunTerminal(sql, run, { state: 'failed', failureKind: 'too-large' }, input.claimNonce, now);
          return { status: 'too-large' };
        }
        const readingId = crypto.randomUUID();
        sql.exec(
          `INSERT INTO readings (id, interview_id, run_id, summary) VALUES (?, ?, ?, ?)`,
          readingId,
          run.interview_id,
          run.id,
          outcome.reading.summary,
        );
        for (const passage of outcome.reading.passages) {
          const codeId = passage.code && 'codeId' in passage.code ? passage.code.codeId : null;
          const codeProposed = passage.code && 'proposed' in passage.code ? passage.code.proposed : null;
          sql.exec(
            `INSERT INTO passages (
               id, interview_id, reading_id, added_by, span_turn, span_start, span_end,
               text, code_id, code_proposed, model_reason
             ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
            crypto.randomUUID(),
            run.interview_id,
            readingId,
            passage.span?.turn ?? null,
            passage.span?.start ?? null,
            passage.span?.end ?? null,
            passage.text,
            codeId,
            codeProposed,
            passage.modelReason,
          );
        }
      } else {
        const livePassageIds = new Set(
          sql
            .exec<{ passage_id: string }>(`SELECT passage_id FROM run_sources WHERE run_id = ? AND passage_id IS NOT NULL`, run.id)
            .toArray()
            .map((row) => row.passage_id),
        );
        const keepLive = (ids: readonly string[]) => ids.filter((id) => livePassageIds.has(id));
        const crossCaseReading: CrossCaseReading = {
          id: crypto.randomUUID(),
          studyId: run.study_id,
          runId: run.id,
          patterns: outcome.reading.patterns.map((pattern) => ({
            ...pattern,
            supporting: keepLive(pattern.supporting),
            challenging: keepLive(pattern.challenging),
          })),
          divergences: outcome.reading.divergences.map((divergence) => ({
            ...divergence,
            positions: divergence.positions.map((position) => ({
              ...position,
              passages: keepLive(position.passages),
            })),
          })),
          limitations: outcome.reading.limitations,
        };
        const readingJson = JSON.stringify(crossCaseReading);
        if (utf8Bytes(readingJson) > MAX_STORED_AGGREGATE_BYTES) {
          settleRunTerminal(sql, run, { state: 'failed', failureKind: 'too-large' }, input.claimNonce, now);
          return { status: 'too-large' };
        }
        sql.exec(
          `INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES (?, ?, ?, ?)`,
          crossCaseReading.id,
          run.study_id,
          run.id,
          readingJson,
        );
      }

      const receipt: RunTerminalReceipt = {
        claimNonce: input.claimNonce,
        state: 'complete',
        at: now,
        execution: outcome.execution,
      };
      sql.exec(
        `UPDATE analysis_runs
            SET state = 'complete', failure_kind = NULL, terminal_at = ?, terminal_receipt_json = ?,
                next_due_at = NULL, dispatch_state = 'none', updated_at = ?
          WHERE id = ?`,
        now,
        JSON.stringify(receipt),
        now,
        run.id,
      );
      bumpMutationSeq(sql, now);
      return { status: 'written', replayed: false };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('finish');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
};
