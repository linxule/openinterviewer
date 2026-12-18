// Shared state and invariants for WorkspaceStore domain modules.
//
// Every domain function receives a WorkspaceContext. It never receives an
// HTTP request, a Next context or a provider key: the object owns SQL,
// transactions, the outbox and its single alarm; provider execution happens
// in the Queue consumer.

import { isValidRecoveryEpoch, isValidWorkspaceId } from '../../src/lib/storage/analysisProtocol';
import {
  OPERATION_STATES,
  type MaintenanceState,
  type OperationClass,
  type WorkspaceHoldReason,
} from '../../src/lib/storage/types';

export type { OperationClass };

export type WorkspaceEnv = {
  WORKSPACE_ID?: string;
  ANALYSIS_RECOVERY_EPOCH?: string;
  /** 'open' | 'recovery' only while an installer initializes a fresh object. */
  WORKSPACE_BOOTSTRAP?: string;
  APP_BASE_URL?: string;
  ANALYSIS_QUEUE?: Queue<unknown>;
  [key: string]: unknown;
};

export type WorkspaceMeta = {
  workspaceId: string;
  activatedEpoch: string;
  maintenanceState: MaintenanceState;
  maintenanceVersion: number;
  mutationSeq: number;
};

export type WorkspaceContext = {
  sql: SqlStorage;
  storage: DurableObjectStorage;
  env: WorkspaceEnv;
  /** The object's name as selected by getByName (the configured WORKSPACE_ID). */
  objectName: string | undefined;
};

type MetaRow = {
  workspace_id: string;
  activated_epoch: string;
  maintenance_state: MaintenanceState;
  maintenance_version: number;
  mutation_seq: number;
};

export function readMeta(sql: SqlStorage): WorkspaceMeta | null {
  const rows = sql
    .exec<MetaRow>(
      `SELECT workspace_id, activated_epoch, maintenance_state, maintenance_version, mutation_seq
         FROM workspace_meta WHERE singleton = 1`,
    )
    .toArray();
  if (rows.length !== 1) return null;
  const row = rows[0];
  return {
    workspaceId: row.workspace_id,
    activatedEpoch: row.activated_epoch,
    maintenanceState: row.maintenance_state,
    maintenanceVersion: row.maintenance_version,
    mutationSeq: row.mutation_seq,
  };
}

export type GateResult =
  | { ok: true; meta: WorkspaceMeta }
  | { ok: false; reason: WorkspaceHoldReason };

/**
 * Identity, recovery epoch and maintenance checks performed at every RPC
 * entry. Reads are allowed under an epoch mismatch so an operator can inspect
 * a restored workspace; every write and run operation is refused.
 */
export function gate(ws: WorkspaceContext, operation: OperationClass): GateResult {
  const meta = readMeta(ws.sql);
  if (!meta) return { ok: false, reason: 'schema-unsupported' };
  const configuredId = ws.env.WORKSPACE_ID;
  if (!isValidWorkspaceId(configuredId) || configuredId !== meta.workspaceId) {
    return { ok: false, reason: 'workspace-identity-mismatch' };
  }
  if (ws.objectName !== undefined && ws.objectName !== meta.workspaceId) {
    return { ok: false, reason: 'workspace-identity-mismatch' };
  }
  if (operation !== 'read') {
    const epoch = ws.env.ANALYSIS_RECOVERY_EPOCH;
    if (!isValidRecoveryEpoch(epoch) || epoch !== meta.activatedEpoch) {
      return { ok: false, reason: 'recovery-epoch-mismatch' };
    }
  }
  if (!OPERATION_STATES[operation].includes(meta.maintenanceState)) {
    return { ok: false, reason: 'maintenance' };
  }
  return { ok: true, meta };
}

/** Advance the research mutation sequence (the export snapshot fence). */
export function bumpMutationSeq(sql: SqlStorage, now: number): void {
  sql.exec(
    `UPDATE workspace_meta SET mutation_seq = mutation_seq + 1, updated_at = ? WHERE singleton = 1`,
    now,
  );
}

/**
 * Keep the object's single alarm at or before `dueAt`. Must be awaited inside
 * `storage.transaction(async () => …)` together with the SQL that made the
 * wake-up necessary, so the commit and its wake-up are one durable unit.
 */
export async function armAlarmNoLaterThan(storage: DurableObjectStorage, dueAt: number): Promise<void> {
  const current = await storage.getAlarm();
  if (current === null || dueAt < current) {
    await storage.setAlarm(dueAt);
  }
}

/** Earliest pending run wake-up, or null when no nonterminal work needs one. */
export function earliestJobDue(sql: SqlStorage): number | null {
  const row = sql
    .exec<{ due: number | null }>(`SELECT MIN(next_due_at) AS due FROM analysis_runs WHERE next_due_at IS NOT NULL`)
    .one();
  return typeof row.due === 'number' ? row.due : null;
}

/**
 * Wake-up interval the alarm keeps while the object is held by a condition a
 * compatible redeploy clears (an unreadable schema, a missing or mismatched
 * workspace identity), so dispatch resumes without waiting for a request.
 */
export const HELD_ALARM_RETRY_MS = 60 * 60 * 1000;

export const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DELETION_FENCE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
