// Durable analysis run protocol. Portable: shared by the Next routes, the
// Queue consumer and the WorkspaceStore Durable Object. No backend code here.

// ---------- Tested constants ----------

export const ANALYSIS_CLAIM_LEASE_MS = 180_000;
export const QUEUED_SYNTHESIS_DEADLINE_MS = 120_000;
export const ANALYSIS_ATTACH_MARGIN_MS = 20_000;
export const ANALYSIS_MAX_DISPATCH_ATTEMPTS = 16;
export const ANALYSIS_MAX_PRESTART_AGE_MS = 24 * 60 * 60 * 1000;
export const ANALYSIS_DISPATCH_BACKOFF_BASE_MS = 5_000;
export const ANALYSIS_DISPATCH_BACKOFF_CAP_MS = 30 * 60 * 1000;
export const ANALYSIS_WATCHDOG_AFTER_SEND_MS = 5 * 60 * 1000;
export const ANALYSIS_ALARM_BATCH = 25;
export const ANALYSIS_ALARM_FAILURE_RETRY_MS = 30_000;
export const ANALYSIS_TERMINAL_JOB_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Serialized ceiling for one attached 5.x synthesis preserved in backup. */
export const MAX_ATTACHED_SYNTHESIS_BYTES = 256_000;

/** Backoff before re-dispatching an unacknowledged send (attempt ≥ 1). */
export function dispatchBackoffMs(attempt: number): number {
  const exponent = Math.max(0, Math.min(attempt - 1, 20));
  return Math.min(ANALYSIS_DISPATCH_BACKOFF_BASE_MS * 2 ** exponent, ANALYSIS_DISPATCH_BACKOFF_CAP_MS);
}

// ---------- Internal state (never exposed publicly) ----------

export type AnalysisJobState =
  | 'pending'
  | 'claimed'
  | 'started'
  | 'complete'
  | 'failed'
  | 'recovery-required'
  | 'cancelled';

export const NONTERMINAL_JOB_STATES: ReadonlyArray<AnalysisJobState> = ['pending', 'claimed', 'started'];

export function isNonterminalJobState(state: AnalysisJobState): boolean {
  return state === 'pending' || state === 'claimed' || state === 'started';
}

// ---------- Queue envelope ----------

/** Identifier-only Queue envelope for a 6.0 reading or cross-case run. */
export type AnalysisRunMessageV1 = {
  v: 1;
  workspaceId: string;
  runId: string;
  recoveryEpoch: string;
};

const RUN_ID = /^[A-Za-z0-9_-]{1,120}$/;
const WORKSPACE_ID = /^ws_[a-f0-9]{32}$/;
const EPOCH = /^ep_[a-f0-9]{32}$/;

export function isValidWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_ID.test(value);
}

export function isValidRecoveryEpoch(value: unknown): value is string {
  return typeof value === 'string' && EPOCH.test(value);
}

export type MessageValidation =
  | { status: 'valid'; message: AnalysisRunMessageV1 }
  | { status: 'unknown-version' }
  | { status: 'invalid' };

/** Closed-shape validation. Unknown versions go to the dead-letter path. */
export function validateAnalysisMessage(body: unknown): MessageValidation {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'invalid' };
  const record = body as Record<string, unknown>;
  if (record.v !== 1) {
    return typeof record.v === 'number' && Number.isSafeInteger(record.v) && record.v > 1
      ? { status: 'unknown-version' }
      : { status: 'invalid' };
  }
  const keys = Object.keys(record).sort();
  const expectedRun = ['recoveryEpoch', 'runId', 'v', 'workspaceId'];
  if (keys.length !== expectedRun.length || keys.some((key, index) => key !== expectedRun[index])) {
    return { status: 'invalid' };
  }
  if (
    !isValidWorkspaceId(record.workspaceId)
    || typeof record.runId !== 'string' || !RUN_ID.test(record.runId)
    || !isValidRecoveryEpoch(record.recoveryEpoch)
  ) {
    return { status: 'invalid' };
  }
  return { status: 'valid', message: record as unknown as AnalysisRunMessageV1 };
}
