// Durable analysis generations: researcher retry and status and the Queue
// consumer's claim/start/finish. Every entry re-checks workspace identity,
// recovery epoch, maintenance, parent existence, current generation and claim
// nonce. No provider call and no credential ever reaches this module.

import type {
  InterviewAnalysisFailureKind,
  StoredInterview,
} from '../../src/types';
import type * as Protocol from '../../src/lib/storage/analysisProtocol';
import {
  ANALYSIS_CLAIM_LEASE_MS,
  ANALYSIS_INPUT_SCHEMA_VERSION,
  buildFrozenInput,
  ANALYSIS_MAX_PRESTART_AGE_MS,
  ANALYSIS_POLL_AFTER_MS,
  ANALYSIS_RETRY_RECEIPT_TTL_MS,
  MAX_ATTACHED_SYNTHESIS_BYTES,
  isNonterminalJobState,
} from '../../src/lib/storage/analysisProtocol';
import type { WorkspaceHoldReason } from '../../src/lib/storage/types';
import { isProviderType } from '../../src/lib/providers/synthesisModel';
import { validateSynthesisResult } from '../../src/lib/providerValidation';
import { validateProvenance } from '../../src/lib/synthesisProvenance';
import { validBoundedText } from '../../src/lib/providerRegistry';
import { serializedBytes, utf8Bytes } from '../../src/lib/byteSize';
import type { Execution } from '../../src/lib/conversation/types';
import type { ModelChoice, Protocol as StudyProtocol } from '../../src/lib/protocol/types';
import type { RunSource } from '../../src/lib/reading/crossCase';
import {
  effectivePassages,
  type InterviewPassages,
  type ModelPassage,
  type PersonPassage,
  type ReadingDraft,
} from '../../src/lib/reading/passages';
import { positionsOf } from '../../src/lib/reading/positions';
import {
  targetKey,
  type CrossCaseReading,
  type Passage,
  type PassageCode,
  type ResearcherDecision,
} from '../../src/lib/reading/types';
import type * as Methods from '../../src/lib/storage/methods';
import { logJobEvent, type JobOperation } from '../analysis/telemetry';
import type * as Rpc from './rpcTypes';
import {
  allocateGeneration,
  armAlarmNoLaterThan,
  bumpMutationSeq,
  DELETION_FENCE_TTL_MS,
  earliestJobDue,
  gate,
  readMeta,
  RECEIPT_TTL_MS,
  type WorkspaceContext,
  type WorkspaceMeta,
} from './context';
import {
  ANALYSIS_COLUMNS,
  CorruptRecordError,
  parseRecord,
  projectAnalysisState,
  type AnalysisRow,
} from './projection';
import { chargeBudgetWindows, isValidCounterList } from './budget';
import { interviewAnalysisConfig } from '../../src/lib/interviewCollectionContext';
import { peopleByIds } from './names';
import { decisionOf, type DecisionRow } from './passages';
import { MAX_STORED_AGGREGATE_BYTES } from './reads';
import {
  decodeStudyRow,
  isPlainObject,
  isRevision,
  isSafeTime,
  MAX_ROW_BYTES,
  readStoredRevision,
  readStudyRow,
  readStudyWithCurrent,
} from './studies';
import { transcriptOf } from './transcript';
import type { OpenStep, ResearcherStep } from './access';

export const RETRY_RECEIPT_FAMILY = 'analysis-retry';

const FAILURE_KINDS: ReadonlyArray<InterviewAnalysisFailureKind> = [
  'provider',
  'invalid-output',
  'too-large',
  'timeout',
  'storage',
];
const NONCE = /^[A-Za-z0-9-]{16,64}$/;
const DIGEST = /^[A-Za-z0-9_+/=-]{16,128}$/;

// ---------- Rows ----------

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

type InterviewRow = { id: string; study_id: string; record_json: string };

type TerminalReceipt = { claimNonce: string | null; state: Protocol.AnalysisJobState; at: number };

export function readJob(sql: SqlStorage, jobId: string): JobRow | null {
  return sql.exec<JobRow>(`SELECT ${JOB_COLUMNS} FROM analysis_jobs WHERE job_id = ?`, jobId).toArray()[0] ?? null;
}

function readJobByGeneration(sql: SqlStorage, interviewId: string, generation: number): JobRow | null {
  return sql
    .exec<JobRow>(`SELECT ${JOB_COLUMNS} FROM analysis_jobs WHERE interview_id = ? AND generation = ?`, interviewId, generation)
    .toArray()[0] ?? null;
}

function readActiveJob(sql: SqlStorage, interviewId: string): JobRow | null {
  const rows = sql
    .exec<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM analysis_jobs WHERE interview_id = ? AND state IN ('pending','claimed','started')`,
      interviewId,
    )
    .toArray();
  if (rows.length > 1) throw new CorruptRecordError('analysis');
  return rows[0] ?? null;
}

function countJobs(sql: SqlStorage, interviewId: string): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM analysis_jobs WHERE interview_id = ?`, interviewId).one().n;
}

function readInterview(sql: SqlStorage, interviewId: string): InterviewRow | null {
  return sql
    .exec<InterviewRow>(`SELECT id, study_id, record_json FROM interviews WHERE id = ?`, interviewId)
    .toArray()[0] ?? null;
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

/** The interview a job belongs to, when it still exists and is not fenced. */
export function liveParent(sql: SqlStorage, interviewId: string): InterviewRow | null {
  const interview = readInterview(sql, interviewId);
  if (!interview || isFenced(sql, interview.study_id, interviewId)) return null;
  return interview;
}

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFailureKind(value: unknown): value is InterviewAnalysisFailureKind {
  return typeof value === 'string' && (FAILURE_KINDS as ReadonlyArray<string>).includes(value);
}

export function parseFrozenInput(inputJson: string): Protocol.FrozenAnalysisInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(inputJson);
  } catch {
    throw new CorruptRecordError('analysis');
  }
  if (!isFrozenInput(parsed)) throw new CorruptRecordError('analysis');
  return buildFrozenInput(parsed);
}

function isFrozenInput(value: unknown): value is Protocol.FrozenAnalysisInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const config = input.studyConfig as Record<string, unknown> | null | undefined;
  return input.inputSchemaVersion === ANALYSIS_INPUT_SCHEMA_VERSION
    && typeof input.studyRevision === 'number'
    && Number.isSafeInteger(input.studyRevision)
    && input.studyRevision >= 1
    && isProviderType(input.requestedProvider)
    && validBoundedText(input.requestedModel)
    && !!config
    && typeof config === 'object'
    && !Array.isArray(config)
    && typeof config.id === 'string';
}

function logCorrupt(operation: JobOperation): void {
  logJobEvent({ operation, reason: 'corrupt-record' });
}

// ---------- Scheduler liveness ----------

/**
 * Last time a consumer invocation reached a job RPC past the workspace and
 * epoch fence. Operational liveness only: kept in the object's key-value
 * storage, outside the research tables, the backup families and the mutation
 * sequence.
 */
export const CONSUMER_CONTACT_KEY = 'analysis.consumerContactAt';

function recordConsumerContact(ws: WorkspaceContext): void {
  try {
    ws.storage.kv.put(CONSUMER_CONTACT_KEY, Date.now());
  } catch (error) {
    // Advisory: without it the watchdog charges the budget as if no consumer ran.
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

/**
 * the scheduler stays inert and does not re-arm itself while the
 * workspace is held. Maintenance resume re-arms; a hold cleared any other way
 * (a corrected epoch or identity binding) is healed by the next job-capable
 * entry that finds due work without an alarm.
 */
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

// ---------- Public projection ----------

function pendingBody(job: JobRow): Protocol.AnalysisStatusBody {
  return {
    status: 'pending',
    generation: job.generation,
    phase: job.state === 'pending' ? 'queued' : 'running',
    pollAfterMs: ANALYSIS_POLL_AFTER_MS,
  };
}

const RECOVERY_BODY = (generation: number): Protocol.AnalysisStatusBody => ({
  status: 'failed',
  generation,
  failureKind: 'timeout',
  recoveryRequired: true,
});

/**
 * The closed status body for an interview. Nonterminal analysis state without
 * an active job can only come from a restore or import: it projects
 * recovery-required, never an eligible not-scheduled record, except a
 * generation-0 record that never had a job.
 */
function statusBody(
  record: StoredInterview,
  row: AnalysisRow | null,
  active: JobRow | null,
  jobCount: number,
): Protocol.AnalysisStatusBody {
  if (active) return pendingBody(active);
  if (row) {
    projectAnalysisState(row);
    const generation = row.current_generation;
    if (row.status === 'complete') return { status: 'complete', generation };
    if (row.status === 'failed') {
      if (row.recovery_required === 1) return RECOVERY_BODY(generation);
      if (!isFailureKind(row.failure_kind)) throw new CorruptRecordError('analysis');
      return { status: 'failed', generation, failureKind: row.failure_kind, recoveryRequired: false };
    }
    // An attempted generation-0 record may have executed: never schedulable.
    if (row.status === 'pending' && generation === 0 && jobCount === 0 && !record.synthesis && row.attempts === 0) {
      return { status: 'pending', generation: 0, phase: 'not-scheduled' };
    }
    return RECOVERY_BODY(generation);
  }
  if (jobCount > 0) throw new CorruptRecordError('analysis');
  if (record.synthesis) return { status: 'complete', generation: 0 };
  const legacy = record.analysis;
  if (!legacy) return { status: 'pending', generation: 0, phase: 'not-scheduled' };
  if (legacy.status === 'pending') {
    return legacyAttempts(record).attempts === 0 ? { status: 'pending', generation: 0, phase: 'not-scheduled' } : RECOVERY_BODY(0);
  }
  if (legacy.status === 'running') return RECOVERY_BODY(0);
  if (legacy.status === 'failed' && isFailureKind(legacy.failureKind)) {
    return legacy.failureKind === 'timeout' && legacy.recoveryRequired
      ? RECOVERY_BODY(0)
      : { status: 'failed', generation: 0, failureKind: legacy.failureKind, recoveryRequired: false };
  }
  throw new CorruptRecordError('record');
}

function jobBody(job: JobRow): Protocol.AnalysisStatusBody | null {
  if (isNonterminalJobState(job.state)) return pendingBody(job);
  if (job.state === 'complete') return { status: 'complete', generation: job.generation };
  if (job.state === 'recovery-required') return RECOVERY_BODY(job.generation);
  if (job.state === 'failed' && isFailureKind(job.failure_kind)) {
    return { status: 'failed', generation: job.generation, failureKind: job.failure_kind, recoveryRequired: false };
  }
  return null;
}

type InterviewState = {
  record: StoredInterview;
  row: AnalysisRow | null;
  active: JobRow | null;
  jobCount: number;
};

/** Null when the record is not an analyzable (completed) interview. */
function readInterviewState(sql: SqlStorage, interview: InterviewRow): InterviewState | null {
  const record = parseRecord(interview.record_json, interview.id);
  if (record.studyId !== interview.study_id) throw new CorruptRecordError('record');
  if (record.status !== 'completed') return null;
  return {
    record,
    row: readAnalysisRow(sql, interview.id),
    active: readActiveJob(sql, interview.id),
    jobCount: countJobs(sql, interview.id),
  };
}

// ---------- Researcher: status ----------

export async function readAnalysisStatus(
  ws: WorkspaceContext,
  input: Rpc.AnalysisStatusInput,
): Promise<Protocol.ReadAnalysisStatusOutcome> {
  const gated = gate(ws, 'read');
  if (!gated.ok) return { status: 'unavailable' };
  try {
    const interview = liveParent(ws.sql, input.interviewId);
    if (!interview || interview.study_id !== input.studyId) return { status: 'not-found' };
    const state = readInterviewState(ws.sql, interview);
    if (!state) return { status: 'not-found' };
    const body = statusBody(state.record, state.row, state.active, state.jobCount);
    if (body.status === 'pending' && body.phase !== 'not-scheduled') await restoreLostWakeUp(ws);
    return { status: 'ok', body };
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('status');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
}

// ---------- Researcher: explicit retry ----------

type RetryReceiptRow = {
  fingerprint: string;
  target_id: string | null;
  disposition: string;
  result_json: string | null;
  expires_at: number;
};

function storeRetryReceipt(
  sql: SqlStorage,
  input: Protocol.AcceptAnalysisRetryInput,
  disposition: 'accepted' | 'existing',
  generation: number,
): void {
  sql.exec(
    `INSERT INTO idempotency_receipts
       (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       fingerprint = excluded.fingerprint, target_id = excluded.target_id,
       disposition = excluded.disposition, result_json = excluded.result_json,
       created_at = excluded.created_at, expires_at = excluded.expires_at`,
    RETRY_RECEIPT_FAMILY,
    input.requestKeyDigest,
    input.requestFingerprint,
    input.interviewId,
    disposition,
    JSON.stringify({ generation }),
    input.now,
    input.now + ANALYSIS_RETRY_RECEIPT_TTL_MS,
  );
}

function receiptGeneration(receipt: RetryReceiptRow): number {
  let parsed: unknown;
  try {
    parsed = receipt.result_json === null ? null : JSON.parse(receipt.result_json);
  } catch {
    throw new CorruptRecordError('analysis');
  }
  const generation = (parsed as { generation?: unknown } | null)?.generation;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new CorruptRecordError('analysis');
  }
  return generation;
}

function validRetryInput(input: Protocol.AcceptAnalysisRetryInput): boolean {
  return typeof input.studyId === 'string'
    && typeof input.interviewId === 'string'
    && typeof input.requestKeyDigest === 'string' && DIGEST.test(input.requestKeyDigest)
    && typeof input.requestFingerprint === 'string' && DIGEST.test(input.requestFingerprint)
    && Number.isSafeInteger(input.expectedGeneration) && input.expectedGeneration >= 0
    && Number.isSafeInteger(input.now) && input.now > 0
    && isFrozenInput(input.input)
    && input.input.studyConfig.id === input.studyId
    && (input.budget === undefined || isValidCounterList(input.budget));
}

function legacyAttempts(record: StoredInterview): { attempts: number; lastAttemptAt: number | null } {
  const legacy = record.analysis;
  return {
    attempts: legacy && isSafeCount(legacy.attempts) ? legacy.attempts : 0,
    lastAttemptAt: legacy && isSafeCount(legacy.lastAttemptAt) ? legacy.lastAttemptAt : null,
  };
}

export async function acceptAnalysisRetry(
  ws: WorkspaceContext,
  input: Protocol.AcceptAnalysisRetryInput,
): Promise<Protocol.AcceptAnalysisRetryOutcome> {
  const gated = gate(ws, 'researcher-mutation');
  if (!gated.ok) return { status: 'held', reason: gated.reason };
  if (!validRetryInput(input)) return { status: 'unavailable' };
  const meta = gated.meta;
  // Minted outside the transaction callback so a retried callback reuses it.
  const jobId = crypto.randomUUID();
  const { sql } = ws;
  try {
    return await ws.storage.transaction(async (): Promise<Protocol.AcceptAnalysisRetryOutcome> => {
      const interview = liveParent(sql, input.interviewId);
      if (!interview || interview.study_id !== input.studyId) return { status: 'not-found' };
      const studyRow = readStudyRow(ws, input.studyId);
      if (!studyRow) return { status: 'not-found' };
      const study = decodeStudyRow(studyRow);
      if (!study) return { status: 'unavailable' };
      const state = readInterviewState(sql, interview);
      if (!state) return { status: 'not-found' };
      const currentGeneration = state.active?.generation ?? state.row?.current_generation ?? 0;

      const receipt = sql
        .exec<RetryReceiptRow>(
          `SELECT fingerprint, target_id, disposition, result_json, expires_at FROM idempotency_receipts
            WHERE operation_family = ? AND key_digest = ?`,
          RETRY_RECEIPT_FAMILY,
          input.requestKeyDigest,
        )
        .toArray()[0];
      // An expired receipt is ignored; the generation check below still stops
      // it from allocating over a different expectedGeneration.
      if (receipt && receipt.expires_at > input.now) {
        if (receipt.fingerprint !== input.requestFingerprint || receipt.target_id !== input.interviewId) {
          return { status: 'key-conflict' };
        }
        const generation = receiptGeneration(receipt);
        if (generation > currentGeneration) throw new CorruptRecordError('analysis');
        const status = receipt.disposition === 'existing' ? 'existing' : 'accepted';
        if (generation === currentGeneration) {
          return { status, body: statusBody(state.record, state.row, state.active, state.jobCount) };
        }
        const job = readJobByGeneration(sql, input.interviewId, generation);
        const body = job ? jobBody(job) : null;
        return body ? { status, body } : { status: 'state-changed' };
      }

      const body = statusBody(state.record, state.row, state.active, state.jobCount);
      if (body.status === 'complete') {
        return { status: 'already-complete', body: { status: 'already-complete', generation: body.generation } };
      }
      if (state.active) {
        storeRetryReceipt(sql, input, 'existing', state.active.generation);
        await restoreLostWakeUp(ws);
        return { status: 'existing', body: pendingBody(state.active) };
      }
      if (input.expectedGeneration !== currentGeneration) return { status: 'state-changed' };
      // Acceptance-time configuration must be the study's current revision.
      if (study.revision !== input.input.studyRevision) return { status: 'state-changed' };
      const frozen = buildFrozenInput({ ...input.input, studyConfig: interviewAnalysisConfig(state.record, study.config) });
      const generation = currentGeneration + 1;
      if (!Number.isSafeInteger(generation)) return { status: 'unavailable' };
      // only a newly allocated generation pays; every branch above
      // (receipt replay, existing active generation, refusals) is free.
      if (input.budget) {
        const charged = chargeBudgetWindows(ws, input.budget, input.now);
        if (charged.status === 'corrupt') {
          logCorrupt('retry');
          return { status: 'unavailable' };
        }
        if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };
      }

      if (!state.row) {
        const legacy = legacyAttempts(state.record);
        sql.exec(
          `INSERT INTO analysis (interview_id, status, current_generation, attempts, last_attempt_at,
             failure_kind, recovery_required, study_revision, synthesis_json, provenance_json, updated_at)
           VALUES (?, 'pending', 0, ?, ?, NULL, 0, NULL, NULL, NULL, ?)`,
          input.interviewId,
          legacy.attempts,
          legacy.lastAttemptAt ?? input.now,
          input.now,
        );
      }
      const dueAt = allocateGeneration(ws, {
        interviewId: input.interviewId,
        generation,
        jobId,
        recoveryEpoch: meta.activatedEpoch,
        frozen,
        now: input.now,
      });
      storeRetryReceipt(sql, input, 'accepted', generation);
      bumpMutationSeq(sql, input.now);
      await armAlarmNoLaterThan(ws.storage, dueAt);
      return {
        status: 'accepted',
        body: { status: 'pending', generation, phase: 'queued', pollAfterMs: ANALYSIS_POLL_AFTER_MS },
      };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('retry');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
}

// ---------- Queue consumer RPCs ----------

type FenceFailure = 'stale' | 'held';

/** Workspace, epoch and maintenance gate for consumer RPCs. */
function settlementGate(ws: WorkspaceContext, fence: Protocol.JobFence): { ok: true; meta: WorkspaceMeta } | { ok: false; status: FenceFailure } {
  const gated = gate(ws, 'job-settlement');
  if (!gated.ok) return { ok: false, status: gateFailure(gated.reason) };
  if (fence.workspaceId !== gated.meta.workspaceId || fence.recoveryEpoch !== gated.meta.activatedEpoch) {
    return { ok: false, status: 'stale' };
  }
  return { ok: true, meta: gated.meta };
}

function gateFailure(reason: WorkspaceHoldReason): FenceFailure {
  return reason === 'recovery-epoch-mismatch' ? 'stale' : 'held';
}

/**
 * Claim, start and finish decisions use the object's own clock. The
 * caller's `now` is advisory and never moves a lease in either direction.
 */
function objectNow(): number {
  return Date.now();
}

/** past this age an unstarted generation may no longer reach the provider. */
function pastPrestartCap(job: JobRow, now: number): boolean {
  return now - job.allocated_at >= ANALYSIS_MAX_PRESTART_AGE_MS;
}

type CurrentJob =
  | { status: 'current'; job: JobRow; interview: InterviewRow; row: AnalysisRow }
  | { status: 'not-found' | 'cancelled' | 'stale' };

/** The job named by the fence, if it is still the current generation of a live interview. */
function currentJob(sql: SqlStorage, fence: Protocol.JobFence): CurrentJob {
  const job = readJob(sql, fence.jobId);
  if (!job) return { status: 'not-found' };
  if (
    job.interview_id !== fence.interviewId
    || job.generation !== fence.generation
    || job.recovery_epoch !== fence.recoveryEpoch
  ) {
    return { status: 'stale' };
  }
  if (job.state === 'cancelled') return { status: 'cancelled' };
  const interview = liveParent(sql, job.interview_id);
  if (!interview) return { status: 'cancelled' };
  const row = readAnalysisRow(sql, job.interview_id);
  if (!row) throw new CorruptRecordError('analysis');
  if (row.current_generation !== job.generation) return { status: 'stale' };
  return { status: 'current', job, interview, row };
}

function claimedInputs(job: JobRow, interview: InterviewRow, leaseExpiresAt: number): Protocol.ClaimedAnalysisInputs {
  const frozen = parseFrozenInput(job.input_json);
  if (frozen.requestedProvider !== job.requested_provider || frozen.requestedModel !== job.requested_model) {
    throw new CorruptRecordError('analysis');
  }
  const record = parseRecord(interview.record_json, interview.id);
  // A job can only have been allocated for a completed interview.
  if (record.status !== 'completed') throw new CorruptRecordError('record');
  if (
    !Array.isArray(record.transcript)
    || !record.behaviorData || typeof record.behaviorData !== 'object'
    || (record.participantProfile != null && typeof record.participantProfile !== 'object')
  ) {
    throw new CorruptRecordError('record');
  }
  return {
    frozen,
    interview: {
      id: record.id,
      studyId: record.studyId,
      transcript: record.transcript,
      participantProfile: record.participantProfile ?? null,
      behaviorData: record.behaviorData,
    },
    leaseExpiresAt,
  };
}

export async function claimAnalysisJob(
  ws: WorkspaceContext,
  input: Protocol.ClaimAnalysisJobInput,
): Promise<Protocol.ClaimAnalysisJobOutcome> {
  const entry = settlementGate(ws, input);
  if (!entry.ok) return { status: entry.status };
  recordConsumerContact(ws);
  if (typeof input.claimNonce !== 'string' || !NONCE.test(input.claimNonce)) return { status: 'stale' };
  const now = objectNow();
  const { sql } = ws;
  try {
    return await ws.storage.transaction(async (): Promise<Protocol.ClaimAnalysisJobOutcome> => {
      const current = currentJob(sql, input);
      if (current.status !== 'current') return { status: current.status };
      const { job, interview, row } = current;
      switch (job.state) {
        case 'complete':
        case 'failed':
        case 'recovery-required':
          return { status: 'terminal' };
        case 'cancelled':
          return { status: 'cancelled' };
        case 'started':
          return { status: 'busy' };
        case 'claimed':
          // Only the invocation that owns the claim may recover its lost reply.
          // The replay does not check lease expiry: an expired lease cannot
          // start, because markAnalysisStarted refuses it (lease-insufficient)
          // and the consumer acks that without a provider call.
          if (job.claim_nonce !== input.claimNonce || job.claim_expires_at === null) return { status: 'busy' };
          return { status: 'claimed', replayed: true, inputs: claimedInputs(job, interview, job.claim_expires_at) };
        case 'pending':
          break;
      }
      // A late delivery cannot bypass the pre-start cap the watchdog enforces.
      if (pastPrestartCap(job, now)) {
        settleJob(sql, job, { state: 'failed', failureKind: 'storage' }, null, now);
        logJobEvent({ operation: 'claim', reason: 'dispatch-exhausted' });
        return { status: 'terminal' };
      }
      if (!isSafeCount(row.attempts)) throw new CorruptRecordError('analysis');
      // A valid exhausted counter refuses further attempts without relabeling corruption.
      if (row.attempts >= Number.MAX_SAFE_INTEGER) return { status: 'unavailable' };
      const leaseExpiresAt = now + ANALYSIS_CLAIM_LEASE_MS;
      const inputs = claimedInputs(job, interview, leaseExpiresAt);
      sql.exec(
        `UPDATE analysis_jobs
            SET state = 'claimed', claim_nonce = ?, claimed_at = ?, claim_expires_at = ?,
                next_due_at = ?, updated_at = ?
          WHERE job_id = ?`,
        input.claimNonce,
        now,
        leaseExpiresAt,
        leaseExpiresAt,
        now,
        job.job_id,
      );
      sql.exec(
        `UPDATE analysis SET status = 'running', attempts = attempts + 1, last_attempt_at = ?, updated_at = ?
          WHERE interview_id = ?`,
        now,
        now,
        job.interview_id,
      );
      bumpMutationSeq(sql, now);
      await armAlarmNoLaterThan(ws.storage, leaseExpiresAt);
      return { status: 'claimed', replayed: false, inputs };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) {
      logCorrupt('claim');
      return { status: 'corrupt' };
    }
    return { status: 'unavailable' };
  }
}

export async function markAnalysisStarted(
  ws: WorkspaceContext,
  input: Protocol.MarkStartedInput,
): Promise<Protocol.MarkStartedOutcome> {
  const entry = settlementGate(ws, input);
  if (!entry.ok) return { status: entry.status };
  recordConsumerContact(ws);
  if (!Number.isSafeInteger(input.requiredRemainingMs) || input.requiredRemainingMs <= 0) {
    return { status: 'unavailable' };
  }
  const now = objectNow();
  const { sql } = ws;
  try {
    return await ws.storage.transaction(async (): Promise<Protocol.MarkStartedOutcome> => {
      const current = currentJob(sql, input);
      if (current.status !== 'current') return { status: 'stale' };
      const { job } = current;
      if (
        (job.state !== 'claimed' && job.state !== 'started')
        || job.claim_nonce !== input.claimNonce
        || job.claim_expires_at === null
      ) {
        return { status: 'stale' };
      }
      if (job.claim_expires_at - now < input.requiredRemainingMs) return { status: 'lease-insufficient' };
      if (job.state === 'started') {
        return { status: 'started', replayed: true, leaseExpiresAt: job.claim_expires_at };
      }
      if (pastPrestartCap(job, now)) {
        settleJob(sql, job, { state: 'failed', failureKind: 'storage' }, null, now);
        logJobEvent({ operation: 'start', reason: 'dispatch-exhausted' });
        return { status: 'stale' };
      }
      sql.exec(
        `UPDATE analysis_jobs SET state = 'started', started_at = ?, updated_at = ? WHERE job_id = ?`,
        now,
        now,
        job.job_id,
      );
      // The claim already armed the lease watchdog; keep it no later than that.
      await armAlarmNoLaterThan(ws.storage, job.claim_expires_at);
      return { status: 'started', replayed: false, leaseExpiresAt: job.claim_expires_at };
    });
  } catch (error) {
    if (error instanceof CorruptRecordError) logCorrupt('start');
    return { status: 'unavailable' };
  }
}

// ---------- Terminal settlement (shared with the scheduler) ----------

export type TerminalSettlement =
  | { state: 'failed'; failureKind: Exclude<InterviewAnalysisFailureKind, 'timeout'> }
  | { state: 'recovery-required' }
  | { state: 'cancelled' };

/**
 * Move a nonterminal job to a terminal state and project it onto the
 * interview's analysis row when the job is still its current generation.
 * Synchronous SQL: callers run it inside a transaction.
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

function terminalReceiptNonce(job: JobRow): string | null {
  if (!job.terminal_receipt_json) return null;
  try {
    const receipt = JSON.parse(job.terminal_receipt_json) as Partial<TerminalReceipt>;
    return typeof receipt.claimNonce === 'string' ? receipt.claimNonce : null;
  } catch {
    return null;
  }
}

type PreparedComplete =
  | { valid: true; synthesisJson: string; provenanceJson: string }
  | { valid: false; failureKind: 'invalid-output' | 'too-large' };

function prepareComplete(
  outcome: Extract<Protocol.FinishAnalysisJobInput['outcome'], { kind: 'complete' }>,
): PreparedComplete {
  let synthesis;
  try {
    synthesis = validateSynthesisResult(outcome.synthesis);
  } catch {
    return { valid: false, failureKind: 'invalid-output' };
  }
  const provenance = outcome.provenance ? validateProvenance(outcome.provenance) : null;
  if (!provenance) {
    return { valid: false, failureKind: 'invalid-output' };
  }
  if (serializedBytes(synthesis) > MAX_ATTACHED_SYNTHESIS_BYTES) return { valid: false, failureKind: 'too-large' };
  return { valid: true, synthesisJson: JSON.stringify(synthesis), provenanceJson: JSON.stringify(provenance) };
}

function validOutcome(outcome: Protocol.FinishAnalysisJobInput['outcome'] | undefined): boolean {
  if (!outcome || typeof outcome !== 'object') return false;
  if (outcome.kind === 'complete') return !!outcome.synthesis && !!outcome.provenance;
  if (outcome.kind === 'failed') return isFailureKind(outcome.failureKind) && (outcome.failureKind as string) !== 'timeout';
  return outcome.kind === 'uncertain';
}

export async function finishAnalysisJob(
  ws: WorkspaceContext,
  input: Protocol.FinishAnalysisJobInput,
): Promise<Protocol.FinishAnalysisJobOutcome> {
  const entry = settlementGate(ws, input);
  if (!entry.ok) return { status: entry.status };
  recordConsumerContact(ws);
  if (!validOutcome(input.outcome)) return { status: 'stale' };
  const now = objectNow();
  const { sql } = ws;
  try {
    return ws.storage.transactionSync((): Protocol.FinishAnalysisJobOutcome => {
      const current = currentJob(sql, input);
      if (current.status !== 'current') return { status: 'stale' };
      const { job } = current;
      if (job.state === 'complete' || job.state === 'failed' || job.state === 'recovery-required') {
        // Response loss: the same invocation reads its committed receipt; nobody else can.
        return terminalReceiptNonce(job) === input.claimNonce
          ? { status: 'written', replayed: true }
          : { status: 'stale' };
      }
      if (job.claim_nonce !== input.claimNonce || job.claim_expires_at === null) return { status: 'stale' };
      const outcome = input.outcome;
      const startedRequired = outcome.kind !== 'failed';
      if (startedRequired ? job.state !== 'started' : job.state !== 'claimed' && job.state !== 'started') {
        return { status: 'stale' };
      }
      if (now >= job.claim_expires_at) return { status: 'lease-expired' };

      if (outcome.kind === 'failed') {
        settleJob(sql, job, { state: 'failed', failureKind: outcome.failureKind }, input.claimNonce, now);
        return { status: 'written', replayed: false };
      }
      if (outcome.kind === 'uncertain') {
        settleJob(sql, job, { state: 'recovery-required' }, input.claimNonce, now);
        return { status: 'written', replayed: false };
      }
      const frozen = parseFrozenInput(job.input_json);
      const prepared = prepareComplete(outcome);
      if (!prepared.valid) {
        settleJob(sql, job, { state: 'failed', failureKind: prepared.failureKind }, input.claimNonce, now);
        return prepared.failureKind === 'too-large' ? { status: 'too-large' } : { status: 'written', replayed: false };
      }
      const receipt: TerminalReceipt = { claimNonce: input.claimNonce, state: 'complete', at: now };
      sql.exec(
        `UPDATE analysis
            SET status = 'complete', synthesis_json = ?, provenance_json = ?, study_revision = ?,
                failure_kind = NULL, recovery_required = 0, updated_at = ?
          WHERE interview_id = ? AND current_generation = ?`,
        prepared.synthesisJson,
        prepared.provenanceJson,
        frozen.studyRevision,
        now,
        job.interview_id,
        job.generation,
      );
      sql.exec(
        `UPDATE analysis_jobs
            SET state = 'complete', failure_kind = NULL, terminal_at = ?, terminal_receipt_json = ?,
                next_due_at = NULL, dispatch_state = 'none', updated_at = ?
          WHERE job_id = ?`,
        now,
        JSON.stringify(receipt),
        now,
        job.job_id,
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
}

// ---------- 6.0 runs, readings and comparisons ----------

export const READING_RECEIPT_FAMILY = 'reading-request';
export const CROSS_CASE_RECEIPT_FAMILY = 'crosscase-request';
export const RUN_CANCELLED_FAMILY = 'run-cancelled';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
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
  return { provider: parsed.provider, model: parsed.model };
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

export const requestReading: ResearcherStep<'requestReading'> = async (ws, _grant, input) => {
  if (
    !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0
    || typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)
    || !isValidCounterList(input.budget?.counters)
    || !isSafeTime(input.now)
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
  if (!found) return { status: 'not-found' };

  const keyDigest = `${interview.id}:${input.idempotencyKey}`;
  const fingerprint = String(input.expectedGeneration);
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
    .exec<{ id: string; generation: number; state: Methods.RunState }>(
      `SELECT id, generation, state FROM analysis_runs WHERE interview_id = ? AND kind = 'reading' ORDER BY generation DESC`,
      interview.id,
    )
    .toArray();
  const currentGeneration = runs[0]?.generation ?? 0;
  const active = runs.find((run) => isNonterminalJobState(run.state));
  if (active) {
    if (input.expectedGeneration === active.generation || input.expectedGeneration === active.generation - 1) {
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
    JSON.stringify(found.current.protocol.models.reading),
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

export const requestCrossCase: ResearcherStep<'requestCrossCase'> = async (ws, _grant, input) => {
  if (
    !Array.isArray(input.interviewIds)
    || !input.interviewIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200)
    || typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)
    || !isValidCounterList(input.budget?.counters)
    || !isSafeTime(input.now)
  ) {
    return { status: 'invalid' };
  }
  const { sql } = ws;
  const found = readStudyWithCurrent(ws, input.studyId);
  if (!found || isFenced(sql, input.studyId, '')) return { status: 'not-found' };

  const wantedIds = [...new Set(input.interviewIds)];
  const keyDigest = `${input.studyId}:${input.idempotencyKey}`;
  const fingerprint = JSON.stringify([...wantedIds].sort());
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
  let totalPassages = 0;
  for (const interview of interviews) {
    const latestReading = sql
      .exec<{ id: string }>(
        `SELECT rd.id FROM readings rd
           JOIN analysis_runs r ON r.id = rd.run_id
          WHERE rd.interview_id = ? AND r.state = 'complete'
          ORDER BY r.generation DESC LIMIT 1`,
        interview.id,
      )
      .toArray()[0];
    const rawPassages = sql
      .exec<PassageRow>(
        `SELECT ${PASSAGE_COLUMNS} FROM passages
          WHERE interview_id = ? AND (added_by IS NOT NULL OR reading_id = ?)
          ORDER BY COALESCE(span_turn, 2147483647), COALESCE(span_start, 0), id`,
        interview.id,
        latestReading?.id ?? '',
      )
      .toArray()
      .map(passageOfRow);
    const pinned = rawPassages.filter((passage): passage is ModelPassage => passage.source === 'reading');
    const people = rawPassages.filter((passage): passage is PersonPassage => passage.source === 'person');
    const decisions = decisionsForKeys(sql, rawPassages.map((passage) => targetKey({ kind: 'passage', passageId: passage.id })));
    const effective = effectivePassages(pinned, people, decisions);
    totalPassages += effective.length;
    perInterview.push({ interviewId: interview.id, passages: effective });
  }
  if (totalPassages === 0) return { status: 'empty' };

  const plannedSources: Array<{
    interview_id: string;
    passage_id: string | null;
    text: string | null;
    code_id: string | null;
    code_proposed: string | null;
  }> = [];
  for (const entry of perInterview) {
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

  const active = sql
    .exec<{ id: string; spec_revision: number }>(
      `SELECT id, spec_revision FROM analysis_runs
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
    const sameInput =
      active.spec_revision === found.study.revision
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
    JSON.stringify({ ...found.current.protocol.models.crossCase, sourceInterviews: interviews.length, deletedInterviews: 0 }),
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
      terminal_at: number | null;
      terminal_receipt_json: string | null;
    }>(
      `SELECT r.id AS run_id, rd.id AS reading_id, rd.summary, r.generation, r.spec_revision, r.state,
              r.terminal_at, r.terminal_receipt_json
         FROM analysis_runs r
         LEFT JOIN readings rd ON rd.run_id = r.id
        WHERE r.interview_id = ? AND r.kind = 'reading'
        ORDER BY r.generation ASC`,
      interview.id,
    )
    .toArray()
    .map((row) => ({
      id: row.reading_id ?? row.run_id,
      interviewId: interview.id,
      runId: row.run_id,
      summary: row.summary ?? null,
      generation: row.generation,
      specRevision: row.spec_revision,
      state: row.state,
      execution: row.state === 'complete' ? receiptExecution(row.terminal_receipt_json) : null,
      completedAt: row.state === 'complete' ? row.terminal_at : null,
    }));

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
        interview_id: string;
        passage_id: string | null;
        text: string | null;
        code_id: string | null;
        code_proposed: string | null;
        span_turn: number | null;
      }>(
        `SELECT s.interview_id, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn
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
    return {
      reading,
      sources,
      passages,
      specRevision: row.spec_revision ?? 1,
      execution: receiptExecution(row.terminal_receipt_json),
      completedAt: row.terminal_at,
      deletedInterviews: deletedInterviewsOf(row.model_json, sources.length),
    };
  });

  const runs: Methods.CrossCaseRunStatus[] = sql
    .exec<{ id: string; spec_revision: number; state: Exclude<Methods.RunState, 'complete'>; allocated_at: number }>(
      `SELECT id, spec_revision, state, allocated_at FROM analysis_runs
        WHERE study_id = ? AND kind = 'crossCase' AND state != 'complete'
        ORDER BY allocated_at ASC, id ASC`,
      input.studyId,
    )
    .toArray()
    .map((row) => ({ runId: row.id, specRevision: row.spec_revision, state: row.state, allocatedAt: row.allocated_at }));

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
): { ok: true; meta: WorkspaceMeta } | { ok: false; reply: Methods.Held | { status: 'stale' } } {
  const gated = gate(ws, 'job-settlement');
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
  const model = parseRunModel(run.model_json);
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
      interview_id: string;
      number: number;
      passage_id: string | null;
      text: string | null;
      code_id: string | null;
      code_proposed: string | null;
      span_turn: number | null;
    }>(
      `SELECT s.interview_id, i.number, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn
         FROM run_sources s
         JOIN interviews i ON i.id = s.interview_id AND i.study_id = ?
         LEFT JOIN passages p ON p.id = s.passage_id AND p.interview_id = s.interview_id
        WHERE s.run_id = ? AND i.number IS NOT NULL
        ORDER BY i.number ASC, s.ord ASC`,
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
  return { kind: 'crossCase', protocol, studyId: run.study_id, interviews };
}

export const claimRun: OpenStep<'claimRun'> = async (ws, input) => {
  if (!validRunFence(input)) return { status: 'invalid' };
  const gated = gateRun(ws, input.recoveryEpoch);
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
  const gated = gateRun(ws, input.recoveryEpoch);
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
  const gated = gateRun(ws, input.recoveryEpoch);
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
