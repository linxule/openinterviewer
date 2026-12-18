// Readiness, maintenance modes, operational backup/import and recovery-epoch
// activation.
//
// Operator methods check identity and schema only (gate 'read'): they are the
// controlled path out of maintenance and epoch holds, so they cannot depend
// on those holds being clear. Each one enforces its own precondition instead:
//   transitionMaintenance  compare-and-set on {state, version}; leaving for
//                          any state but `recovery` requires the activated
//                          epoch to match the deployment's.
//   exportBackupPage       frozen or recovery; fixed watermark per backup.
//   importBackupChunk      recovery, and an empty workspace when it begins;
//                          bound to one backup file's complete manifest.
//   activateRecoveryEpoch  recovery; compare-and-set on the activated epoch.
//   restoreToBookmark      frozen or recovery at the expected version, and a
//                          configured epoch already rotated away from the
//                          activated one (point-in-time restore).
// Every change appends operator_audit rows with identifiers and counts only,
// never research content. A scheduled restore writes nothing: the restore
// itself would rewind that row, so it is logged as an operator event instead.

import { createHash } from 'node:crypto';
import { isInterviewLanguage } from '../../src/lib/i18n/languages';
import { isValidRecordingOffsetMs } from '../../src/lib/import/timestamps';
import { isProject, isProjectId, isStudyId } from '../../src/lib/projects/validation';
import { MAX_STIMULUS_HTML_BYTES } from '../../src/lib/protocol/types';
import { STIMULUS_MILESTONE_KINDS } from '../../src/lib/stimulus/bridge';
import type * as Port from '../../src/lib/storage/types';
import {
  defaultLinkLabel,
  isMaintenanceState,
  isRestoreBookmark,
  RESTORE_WINDOW_MS,
  type MaintenanceState,
} from '../../src/lib/storage/types';
import { isValidRecoveryEpoch, isValidWorkspaceId } from '../../src/lib/storage/analysisProtocol';
import {
  BACKUP_FAMILIES,
  BACKUP_FAMILY_NAMES,
  BACKUP_MAX_CHUNK_ROWS,
  backupColumnsFor,
  backupFamiliesForVersion,
  backupFamily,
  backupManifestDigest,
  chunkChecksum,
  isValidBackupRow,
  manifestFromImport,
  type BackupFamily,
  type BackupManifest,
} from '../../src/lib/backup/format';
import { MAX_ATTACHED_SYNTHESIS_BYTES } from '../../src/lib/storage/analysisProtocol';
import { MAX_STORED_AGGREGATE_BYTES } from './reads';
import { MAX_ROW_BYTES } from './studies';
import { CURRENT_SCHEMA_VERSION, LINK_REVOCATION_SCHEMA } from './schema';
import { logRequestEvent } from '../../src/lib/requestLog';
import type * as Rpc from './rpcTypes';
import {
  armAlarmNoLaterThan,
  bumpMutationSeq,
  gate,
  readMeta,
  type WorkspaceContext,
  type WorkspaceMeta,
} from './context';
import { CorruptRecordError, parseRecord } from './projection';
import { decodeAnswerRow, type ExplorationAnswerRow } from './exploration';
import { isExplorationAnswer } from '../../src/lib/exploration/validation';
import { utf8Bytes } from '../../src/lib/byteSize';
import { projectProtocol } from '../../src/lib/protocol/project';
import { storedModelOf } from '../../src/lib/protocol/upgrade';
import { targetKey, type DecisionTarget, type MemoTarget } from '../../src/lib/reading/types';
import { readJob, readRun, settleJob, settleRunTerminal, type JobRow, type RunRow } from './analysis';
import { tableExists } from './migrate';
import { CONVERSION_VERSION, UNFILED_PROJECT_NAME, conversionInputsFromEnv, retireLegacyAnalysis } from './conversion';
import { runningCalls } from './conversation';
import type { StudyConfig } from '../../src/types';

/** Bounded, write-free readiness: schema, identity, epoch and maintenance state. */
export async function readiness(ws: WorkspaceContext): Promise<Port.StoreReadiness> {
  const meta = readMeta(ws.sql);
  if (!meta) return { status: 'held', reason: 'schema-unsupported' };
  const checked = gate(ws, 'job-settlement');
  if (!checked.ok && checked.reason !== 'maintenance') {
    return { status: 'held', reason: checked.reason, maintenance: meta.maintenanceState };
  }
  return { status: 'ready', maintenance: meta.maintenanceState };
}

// ---------- Shared helpers ----------

/** Largest backup page the object materializes, whatever pageSize asks for. */
export const BACKUP_MAX_PAGE_BYTES = 8 * 1024 * 1024;
const BACKUP_ROW_OVERHEAD_BYTES = 256;

function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function epochMatches(ws: WorkspaceContext, meta: WorkspaceMeta): boolean {
  const configured = ws.env.ANALYSIS_RECOVERY_EPOCH;
  return isValidRecoveryEpoch(configured) && configured === meta.activatedEpoch;
}

function storedSchemaVersion(sql: SqlStorage): number {
  const row = sql.exec<{ version: number | null }>(`SELECT MAX(version) AS version FROM schema_migrations`).one();
  return typeof row.version === 'number' ? row.version : 0;
}

function audit(sql: SqlStorage, at: number, action: string, detail: Record<string, unknown>): void {
  sql.exec(`INSERT INTO operator_audit (at, action, detail_json) VALUES (?, ?, ?)`, at, action, JSON.stringify(detail));
}

function logOperator(operation: string, reason?: 'corrupt-record' | 'maintenance-hold' | 'epoch-mismatch' | 'too-large' | 'unavailable'): void {
  logRequestEvent({ event: 'operator.action', operation, ...(reason ? { reason } : {}) });
}

function countRows(sql: SqlStorage, table: string): number {
  // Table names come only from the closed BACKUP_FAMILIES list.
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n;
}

// ---------- Status ----------

export async function operatorStatus(ws: WorkspaceContext): Promise<Rpc.OperatorStatusOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    const { meta } = checked;
    const now = Date.now();
    const counts: Record<string, number> = {};
    for (const family of BACKUP_FAMILIES) counts[family.name] = countRows(ws.sql, family.name);
    counts.operator_audit = countRows(ws.sql, 'operator_audit');
    const jobs = { pending: 0, claimed: 0, started: 0, recoveryRequired: 0, oldestActiveAgeMs: null as number | null };
    for (const row of ws.sql
      .exec<{ state: string; n: number; oldest: number | null }>(
        `SELECT state, COUNT(*) AS n, MIN(allocated_at) AS oldest FROM (
           SELECT state, allocated_at FROM analysis_jobs
           UNION ALL
           SELECT state, allocated_at FROM analysis_runs
         ) GROUP BY state`,
      )
      .toArray()) {
      if (row.state === 'pending') jobs.pending = row.n;
      else if (row.state === 'claimed') jobs.claimed = row.n;
      else if (row.state === 'started') jobs.started = row.n;
      else if (row.state === 'recovery-required') jobs.recoveryRequired = row.n;
      if ((row.state === 'pending' || row.state === 'claimed' || row.state === 'started') && typeof row.oldest === 'number') {
        const age = Math.max(0, now - row.oldest);
        jobs.oldestActiveAgeMs = jobs.oldestActiveAgeMs === null ? age : Math.max(jobs.oldestActiveAgeMs, age);
      }
    }
    const schemaVersion = storedSchemaVersion(ws.sql);
    const scheduledAt = await ws.storage.getAlarm();
    return {
      status: 'ok',
      workspaceId: meta.workspaceId,
      schemaVersion,
      maintenance: { state: meta.maintenanceState, version: meta.maintenanceVersion },
      epoch: { activated: meta.activatedEpoch, configuredMatches: epochMatches(ws, meta) },
      counts,
      jobs,
      alarm: { scheduledAt: typeof scheduledAt === 'number' ? scheduledAt : null },
    };
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------- Maintenance transitions ----------

function transitionAllowed(from: MaintenanceState, to: MaintenanceState): boolean {
  if (from === to) return false;
  if (to === 'recovery') return true;
  switch (from) {
    case 'open':
      return to === 'draining';
    case 'draining':
      return to === 'open' || to === 'frozen';
    case 'frozen':
      return to === 'open' || to === 'draining';
    case 'recovery':
      return to === 'frozen' || to === 'open';
  }
}

type ImportProgress =
  | { status: 'none' }
  | { status: 'in-progress'; manifestDigest: string }
  | { status: 'finalized'; manifestDigest: string; counts: Record<string, number> };

function importProgress(sql: SqlStorage): ImportProgress {
  const rows = sql
    .exec<{ action: string; detail_json: string }>(
      `SELECT action, detail_json FROM operator_audit
        WHERE action IN ('import.begin', 'import.finalize')
        ORDER BY seq DESC LIMIT 1`,
    )
    .toArray();
  if (rows.length === 0) return { status: 'none' };
  const detail = JSON.parse(rows[0].detail_json) as { manifestDigest: string; counts?: Record<string, number> };
  return rows[0].action === 'import.finalize'
    ? { status: 'finalized', manifestDigest: detail.manifestDigest, counts: detail.counts ?? {} }
    : { status: 'in-progress', manifestDigest: detail.manifestDigest };
}

/** The transition that produced `version`, if it is recorded. */
function recordedTransition(sql: SqlStorage, version: number): { from: string; to: string } | null {
  const rows = sql
    .exec<{ detail_json: string }>(
      `SELECT detail_json FROM operator_audit
        WHERE action = 'maintenance.transition' AND json_extract(detail_json, '$.version') = ?
        ORDER BY seq DESC LIMIT 1`,
      version,
    )
    .toArray();
  if (rows.length === 0) return null;
  const detail = JSON.parse(rows[0].detail_json) as { from: string; to: string };
  return { from: detail.from, to: detail.to };
}

type InFlightCounts = { claimed: number; started: number; explorations?: number; interviews?: number };

function inFlightCounts(sql: SqlStorage, now: number): InFlightCounts {
  const counts: InFlightCounts = { claimed: 0, started: 0 };
  for (const row of sql
    .exec<{ state: string; n: number }>(
      `SELECT state, COUNT(*) AS n FROM (
         SELECT state FROM analysis_jobs WHERE state IN ('claimed', 'started')
         UNION ALL
         SELECT state FROM analysis_runs WHERE state IN ('claimed', 'started')
       ) GROUP BY state`,
    )
    .toArray()) {
    if (row.state === 'claimed') counts.claimed = row.n;
    else counts.started = row.n;
  }
  const explorations = countRunningExplorations(sql);
  if (explorations > 0) counts.explorations = explorations;
  const interviews = runningCalls(sql, now);
  if (interviews > 0) counts.interviews = interviews;
  return counts;
}

function countRunningExplorations(sql: SqlStorage): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM exploration_answers WHERE status = 'running'`).one().n;
}

function classifyExplorations(sql: SqlStorage, now: number, failureKind: string): number {
  const count = countRunningExplorations(sql);
  if (count === 0) return 0;
  // Classification must not turn a malformed notebook row into an apparently
  // valid uncertainty marker. Consume and validate rows before the first write.
  for (const row of sql.exec<ExplorationAnswerRow>(
    `SELECT * FROM exploration_answers WHERE status = 'running'`,
  )) {
    if (!decodeAnswerRow(row, isExplorationAnswer)) throw new CorruptRecordError('record');
  }
  sql.exec(`UPDATE exploration_answers SET status = 'recovery-required', updated_at = MAX(updated_at, ?),
    record_json = json_set(record_json, '$.status', 'recovery-required', '$.failureKind', ?, '$.updatedAt', MAX(updated_at, ?))
    WHERE status = 'running'`, now, failureKind, now);
  bumpMutationSeq(sql, now);
  return count;
}

function jobsInStates(sql: SqlStorage, states: ReadonlyArray<'pending' | 'claimed' | 'started'>): JobRow[] {
  return sql
    .exec<{ job_id: string }>(
      `SELECT job_id FROM analysis_jobs WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY job_id`,
      ...states,
    )
    .toArray()
    .map((row) => readJob(sql, row.job_id))
    .filter((job): job is JobRow => job !== null);
}

function runsInStates(sql: SqlStorage, states: ReadonlyArray<'pending' | 'claimed' | 'started'>): RunRow[] {
  return sql
    .exec<{ id: string }>(
      `SELECT id FROM analysis_runs WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY id`,
      ...states,
    )
    .toArray()
    .map((row) => readRun(sql, row.id))
    .filter((run): run is RunRow => run !== null);
}

/**
 * Terminal recovery-required through the jobs module's settlement (receipt
 * without a claim, projection onto the current generation, mutation
 * sequence), then the claim is cleared so no holder can present it again.
 */
function settleRecoveryRequired(sql: SqlStorage, job: JobRow, now: number): void {
  settleJob(sql, job, { state: 'recovery-required' }, null, now);
  sql.exec(`UPDATE analysis_jobs SET claim_nonce = NULL, claim_expires_at = NULL WHERE job_id = ?`, job.job_id);
}

function settleRunRecoveryRequired(sql: SqlStorage, run: RunRow, now: number): void {
  settleRunTerminal(sql, run, { state: 'recovery-required' }, null, now);
  sql.exec(`UPDATE analysis_runs SET claim_nonce = NULL, claim_expires_at = NULL WHERE id = ?`, run.id);
}

/**
 * Explicit classification of in-flight attempts before freezing:
 * only an unstarted 6.0 run returns to its scheduler. A legacy job
 * has no scheduler here, and a started run may have reached its provider;
 * both need explicit recovery.
 */
function classifyInFlight(sql: SqlStorage, now: number, dueAt: number): InFlightCounts {
  const counts: InFlightCounts = { claimed: 0, started: 0 };
  for (const job of jobsInStates(sql, ['claimed', 'started'])) {
    settleRecoveryRequired(sql, job, now);
    if (job.state === 'started') counts.started += 1;
    else counts.claimed += 1;
  }
  for (const run of runsInStates(sql, ['claimed', 'started'])) {
    if (run.state === 'started') {
      settleRunRecoveryRequired(sql, run, now);
      counts.started += 1;
      continue;
    }
    sql.exec(
      `UPDATE analysis_runs
          SET state = 'pending', claim_nonce = NULL, claimed_at = NULL, claim_expires_at = NULL,
              dispatch_state = 'unsent', next_due_at = ?, updated_at = ?
        WHERE id = ?`,
      dueAt,
      now,
      run.id,
    );
    bumpMutationSeq(sql, now);
    counts.claimed += 1;
  }
  const explorations = classifyExplorations(sql, now, 'maintenance');
  if (explorations > 0) counts.explorations = explorations;
  return counts;
}

// A 5.x workspace has no people; once converted, nobody could sign in to it without an installation owner.
const CONVERTED_WITHOUT_OWNER = `SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = ?)
  AND NOT EXISTS (SELECT 1 FROM people WHERE installation_owner = 1) AS n`;

export async function transitionMaintenance(ws: WorkspaceContext, input: Rpc.MaintenanceTransitionInput): Promise<Rpc.MaintenanceTransitionOutcome> {
  try {
    if (
      !isMaintenanceState(input?.expectedState)
      || !isMaintenanceState(input.nextState)
      || !isSafeCount(input.expectedVersion)
      || !isSafeCount(input.now)
    ) {
      return { status: 'invalid-transition' };
    }
    const { expectedState, expectedVersion, nextState, now } = input;
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    if (!transitionAllowed(expectedState, nextState)) return { status: 'invalid-transition' };
    const meta = checked.meta;
    if (meta.maintenanceState !== expectedState || meta.maintenanceVersion !== expectedVersion) {
      // A lost reply is resolved by reading the recorded transition; a newer
      // operator decision is reported, never undone.
      if (meta.maintenanceState === nextState && meta.maintenanceVersion === expectedVersion + 1) {
        const recorded = recordedTransition(ws.sql, meta.maintenanceVersion);
        if (recorded && recorded.from === expectedState && recorded.to === nextState) {
          return { status: 'already', state: meta.maintenanceState, version: meta.maintenanceVersion };
        }
      }
      return { status: 'conflict', state: meta.maintenanceState, version: meta.maintenanceVersion };
    }
    if (nextState !== 'recovery' && !epochMatches(ws, meta)) {
      logOperator('maintenance.transition', 'epoch-mismatch');
      return { status: 'held', reason: 'recovery-epoch-mismatch' };
    }
    if (expectedState === 'recovery' && importProgress(ws.sql).status === 'in-progress') {
      return { status: 'invalid-transition' };
    }
    if (nextState === 'open' && ws.sql.exec<{ n: number }>(CONVERTED_WITHOUT_OWNER, CONVERSION_VERSION).one().n === 1) {
      return { status: 'no-installation-owner' };
    }
    if (nextState === 'frozen' && !input.classifyInFlight) {
      const inFlight = inFlightCounts(ws.sql, now);
      if (inFlight.claimed + inFlight.started + (inFlight.explorations ?? 0) + (inFlight.interviews ?? 0) > 0) return { status: 'in-flight', ...inFlight };
    }
    const version = expectedVersion + 1;
    const apply = (): Rpc.MaintenanceTransitionOutcome | null => {
      const current = readMeta(ws.sql);
      if (!current || current.maintenanceState !== expectedState || current.maintenanceVersion !== expectedVersion) {
        return current
          ? { status: 'conflict', state: current.maintenanceState, version: current.maintenanceVersion }
          : { status: 'unavailable' };
      }
      const classified: InFlightCounts = nextState === 'frozen' ? classifyInFlight(ws.sql, now, Date.now()) : { claimed: 0, started: 0 };
      ws.sql.exec(
        `UPDATE workspace_meta SET maintenance_state = ?, maintenance_version = ?, updated_at = ? WHERE singleton = 1`,
        nextState,
        version,
        now,
      );
      audit(ws.sql, now, 'maintenance.transition', {
        from: expectedState,
        to: nextState,
        version,
        classifiedClaimed: classified.claimed,
        classifiedStarted: classified.started,
        ...(classified.explorations ? { classifiedExplorations: classified.explorations } : {}),
      });
      return null;
    };
    const resumesWork = (expectedState === 'frozen' || expectedState === 'recovery')
      && (nextState === 'open' || nextState === 'draining');
    let refused: Rpc.MaintenanceTransitionOutcome | null;
    if (resumesWork) {
      // The scheduler stays inert while held and does not re-arm itself.
      // Resuming arms it for the object's own now (caller time is advisory),
      // in the same durable unit as the transition: that is no later
      // than the earliest due job or cleanup, and the scheduler's pass then
      // dispatches, cleans up and computes its own next wake-up.
      refused = await ws.storage.transaction(async () => {
        const outcome = apply();
        if (outcome) return outcome;
        await armAlarmNoLaterThan(ws.storage, Date.now());
        return null;
      });
    } else {
      refused = ws.storage.transactionSync(apply);
    }
    if (refused) return refused;
    logOperator('maintenance.transition');
    return { status: 'transitioned', state: nextState, version };
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------- Operational backup export ----------

function sameWatermark(a: { maintenanceVersion: number; mutationSeq: number }, b: { maintenanceVersion: number; mutationSeq: number }): boolean {
  return a.maintenanceVersion === b.maintenanceVersion && a.mutationSeq === b.mutationSeq;
}

function parseKeyCursor(family: BackupFamily, raw: string | null): Array<string | number> | null | 'invalid' {
  if (raw === null) return null;
  if (typeof raw !== 'string' || raw.length > 4096) return 'invalid';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'invalid';
  }
  if (!Array.isArray(parsed) || parsed.length !== family.key.length) return 'invalid';
  for (let index = 0; index < family.key.length; index += 1) {
    const column = family.columns.find((candidate) => candidate.name === family.key[index]);
    const value = parsed[index];
    if (!column) return 'invalid';
    if (column.type === 'text' ? typeof value !== 'string' : !Number.isSafeInteger(value)) return 'invalid';
  }
  return parsed as Array<string | number>;
}

function readBackupRows(
  sql: SqlStorage,
  family: BackupFamily,
  after: Array<string | number> | null,
  pageSize: number,
): { rows: Array<Record<string, SqlStorageValue>>; more: boolean } {
  const keyList = family.key.join(', ');
  const keyTuple = `(${keyList})`;
  const placeholders = `(${family.key.map(() => '?').join(', ')})`;
  const afterClause = after ? `WHERE ${keyTuple} > ${placeholders}` : '';
  const afterBindings = after ?? [];
  const textColumns = family.columns.filter((column) => column.type === 'text').map((column) => column.name);
  const sizeExpression = textColumns.length > 0
    ? textColumns.map((column) => `COALESCE(length(CAST(${column} AS BLOB)), 0)`).join(' + ')
    : '0';
  // Sizes first, so one page never materializes more than the byte budget.
  const keys = sql
    .exec<Record<string, SqlStorageValue>>(
      `SELECT ${keyList}, ${sizeExpression} AS backup_bytes FROM ${family.name}
        ${afterClause} ORDER BY ${keyList} LIMIT ?`,
      ...afterBindings,
      pageSize + 1,
    )
    .toArray();
  let chosen = 0;
  let budget = 0;
  for (const key of keys.slice(0, pageSize)) {
    const cost = (key.backup_bytes as number) + BACKUP_ROW_OVERHEAD_BYTES;
    if (chosen > 0 && budget + cost > BACKUP_MAX_PAGE_BYTES) break;
    chosen += 1;
    budget += cost;
  }
  if (chosen === 0) return { rows: [], more: false };
  const last = keys[chosen - 1];
  const lastKey = family.key.map((column) => last[column]);
  const rows = sql
    .exec<Record<string, SqlStorageValue>>(
      `SELECT ${family.columns.map((column) => column.name).join(', ')} FROM ${family.name}
        WHERE ${keyTuple} <= ${placeholders} ${after ? `AND ${keyTuple} > ${placeholders}` : ''}
        ORDER BY ${keyList}`,
      ...lastKey,
      ...afterBindings,
    )
    .toArray();
  // Raw UTF-8 column bytes undercount JSON string escaping (`\u000b`, `\"`, `\\`);
  // slice by serialized UTF-8 bytes so the encoded JSONL chunk stays <= BACKUP_MAX_PAGE_BYTES.
  let serializedBudget = 512;
  let kept = 0;
  for (const row of rows) {
    const serializedCost = utf8Bytes(JSON.stringify(row)) + 2;
    if (kept > 0 && serializedBudget + serializedCost > BACKUP_MAX_PAGE_BYTES) break;
    kept += 1;
    serializedBudget += serializedCost;
  }
  return {
    rows: kept < rows.length ? rows.slice(0, kept) : rows,
    more: keys.length > chosen || kept < rows.length,
  };
}

export async function exportBackupPage(ws: WorkspaceContext, input: Rpc.BackupPageInput): Promise<Rpc.BackupPageOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    const { meta } = checked;
    if (meta.maintenanceState !== 'frozen' && meta.maintenanceState !== 'recovery') return { status: 'not-frozen' };
    if (meta.maintenanceState === 'recovery' && importProgress(ws.sql).status === 'in-progress') return { status: 'not-frozen' };
    const watermark = { maintenanceVersion: meta.maintenanceVersion, mutationSeq: meta.mutationSeq };
    if (input?.watermark !== null) {
      const presented = input?.watermark;
      if (!presented || !isSafeCount(presented.maintenanceVersion) || !isSafeCount(presented.mutationSeq)) {
        return { status: 'unavailable' };
      }
      if (!sameWatermark(presented, watermark)) return { status: 'watermark-changed' };
    }
    const family = BACKUP_FAMILIES.find((candidate) => candidate.name === input.family) ?? null;
    if (!family || !Number.isSafeInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > BACKUP_MAX_CHUNK_ROWS) {
      return { status: 'unavailable' };
    }
    const after = parseKeyCursor(family, input.cursor);
    if (after === 'invalid') return { status: 'unavailable' };
    const { rows, more } = readBackupRows(ws.sql, family, after, input.pageSize);
    // A value SQL cannot hand back exactly (for example an integer beyond
    // the safe range) would be silently altered by a copy: refuse instead.
    if (!rows.every((row) => isValidBackupRow(family, row))) {
      logOperator('backup.export', 'corrupt-record');
      return { status: 'unavailable' };
    }
    const last = rows[rows.length - 1];
    return {
      status: 'ok',
      watermark,
      family: family.name,
      rows,
      nextCursor: more && last ? JSON.stringify(family.key.map((column) => last[column])) : null,
      families: [...BACKUP_FAMILY_NAMES],
      schemaVersion: storedSchemaVersion(ws.sql),
      workspaceId: meta.workspaceId,
    };
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------- Operational backup import ----------

type Rejection = { status: 'rejected'; errorClass: string; counts?: Record<string, number> };

function reject(errorClass: string, counts?: Record<string, number>): Rejection {
  logOperator('backup.import');
  return counts ? { status: 'rejected', errorClass, counts } : { status: 'rejected', errorClass };
}

function acceptedChunk(sql: SqlStorage, family: string, index: number): { sha256: string; rows: number } | null {
  const rows = sql
    .exec<{ detail_json: string }>(
      `SELECT detail_json FROM operator_audit
        WHERE action = 'import.chunk'
          AND json_extract(detail_json, '$.family') = ?
          AND json_extract(detail_json, '$.index') = ?
        ORDER BY seq DESC LIMIT 1`,
      family,
      index,
    )
    .toArray();
  if (rows.length === 0) return null;
  const detail = JSON.parse(rows[0].detail_json) as { sha256: string; rows: number };
  return { sha256: detail.sha256, rows: detail.rows };
}

function acceptedChunks(sql: SqlStorage): Map<string, Array<{ index: number; rows: number }>> {
  const byFamily = new Map<string, Array<{ index: number; rows: number }>>();
  for (const row of sql
    .exec<{ detail_json: string }>(`SELECT detail_json FROM operator_audit WHERE action = 'import.chunk' ORDER BY seq`)
    .toArray()) {
    const detail = JSON.parse(row.detail_json) as { family: string; index: number; rows: number };
    const list = byFamily.get(detail.family) ?? [];
    list.push({ index: detail.index, rows: detail.rows });
    byFamily.set(detail.family, list);
  }
  return byFamily;
}

function workspaceIsEmpty(sql: SqlStorage): boolean {
  return BACKUP_FAMILIES.every((family) => family.name === 'workspace_meta' || countRows(sql, family.name) === 0);
}

/**
 * Per-row byte ceilings shared with the writers: every assembled row within
 * the measured SQLite row ceiling, and the attached synthesis and stored
 * aggregate within their write limits. Integers count as 8 bytes. A row is
 * charged for its own format's columns only, so a row its format's build
 * accepted is accepted here.
 */
function rowWithinLimits(family: BackupFamily, row: Record<string, string | number | null>, formatVersion: number): boolean {
  let total = 0;
  for (const column of backupColumnsFor(family, formatVersion)) {
    const value = row[column.name];
    total += typeof value === 'string' ? utf8Bytes(value) : 8;
  }
  if (total > MAX_ROW_BYTES) return false;
  if (family.name === 'analysis' && typeof row.synthesis_json === 'string') {
    return utf8Bytes(row.synthesis_json) <= MAX_ATTACHED_SYNTHESIS_BYTES;
  }
  if (family.name === 'aggregates') return utf8Bytes(row.aggregate_json as string) <= MAX_STORED_AGGREGATE_BYTES;
  if (family.name === 'cross_case_readings' && typeof row.reading_json === 'string') {
    return utf8Bytes(row.reading_json) <= MAX_STORED_AGGREGATE_BYTES;
  }
  if (family.name === 'study_stimuli' && typeof row.html === 'string') {
    const htmlBytes = utf8Bytes(row.html);
    return htmlBytes === row.byte_length && htmlBytes >= 1 && htmlBytes <= MAX_STIMULUS_HTML_BYTES;
  }
  return true;
}

/** Cross-row identity checks the SQL constraints cannot express. */
function rowIdentityValid(family: BackupFamily, row: Record<string, string | number | null>): boolean {
  try {
    if (family.name === 'projects') return isProject({
      id: row.id, name: row.name, createdAt: row.created_at, updatedAt: row.updated_at,
    });
    if (family.name === 'study_projects') return isStudyId(row.study_id) && isProjectId(row.project_id);
    // A study saved by 6.0 has no configuration and a 6.0 interview no record: their words are revisions and turns.
    if (family.name === 'studies') {
      if (row.config_json === null || row.config_json === undefined) return true;
      const config = JSON.parse(row.config_json as string) as { id?: unknown } | null;
      return !!config && typeof config === 'object' && config.id === row.id;
    }
    if (family.name === 'interviews') {
      if (row.record_json === null || row.record_json === undefined) return true;
      return parseRecord(row.record_json as string, row.id as string).studyId === row.study_id;
    }
    if (family.name === 'aggregates') {
      const aggregate = JSON.parse(row.aggregate_json as string) as { studyId?: unknown } | null;
      return !!aggregate && aggregate.studyId === row.study_id;
    }
    if (family.name === 'exploration_answers') {
      return decodeAnswerRow(row as ExplorationAnswerRow, isExplorationAnswer) !== null;
    }
    if (family.name === 'imported_interviews') {
      return isStudyId(row.study_id)
        && typeof row.idempotency_key === 'string' && row.idempotency_key.trim().length > 0
        && typeof row.request_sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.request_sha256)
        && isInterviewLanguage(row.language);
    }
    if (family.name === 'imported_turns') {
      return (row.role === 'interviewer' || row.role === 'participant')
        && typeof row.seq === 'number' && row.seq >= 1
        && typeof row.text === 'string' && row.text.trim().length > 0
        && (row.offset_ms === null || row.offset_ms === undefined || isValidRecordingOffsetMs(row.offset_ms));
    }
    if (family.name === 'study_stimuli') {
      return isStudyId(row.study_id)
        && typeof row.id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(row.id)
        && typeof row.html === 'string'
        && createHash('sha256').update(row.html, 'utf8').digest('hex') === row.sha256;
    }
    if (family.name === 'session_stimulus_events') {
      return typeof row.kind === 'string'
        && (STIMULUS_MILESTONE_KINDS as readonly string[]).includes(row.kind)
        && typeof row.for_seq === 'number' && row.for_seq >= 1
        && typeof row.ord === 'number' && row.ord >= 0
        && typeof row.at_ms === 'number' && row.at_ms >= 0
        && typeof row.label === 'string' && row.label.trim().length > 0;
    }
    return true;
  } catch (error) {
    if (error instanceof CorruptRecordError || error instanceof SyntaxError) return false;
    throw error;
  }
}

const LEGACY_STAGE_FAMILIES: ReadonlySet<string> = new Set(['studies', 'study_projects', 'consents']);

function importTargetTable(familyName: string, formatVersion: number): string {
  return formatVersion < 6 && LEGACY_STAGE_FAMILIES.has(familyName) ? `_import_${familyName}` : familyName;
}

function ensureLegacyStagingTables(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS _import_studies (
    id TEXT PRIMARY KEY,
    config_json TEXT,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    interview_count INTEGER NOT NULL DEFAULT 0 CHECK (interview_count >= 0),
    is_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
    sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
    project_id TEXT,
    collecting TEXT NOT NULL DEFAULT 'open' CHECK (collecting IN ('open', 'paused')),
    next_interview_number INTEGER NOT NULL DEFAULT 1 CHECK (next_interview_number >= 1)
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS _import_study_projects (study_id TEXT PRIMARY KEY, project_id TEXT NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS _import_consents (
    session_digest TEXT PRIMARY KEY,
    study_id TEXT NOT NULL,
    record_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
}

function dropLegacyStagingTables(sql: SqlStorage): void {
  sql.exec('DROP TABLE IF EXISTS _import_studies');
  sql.exec('DROP TABLE IF EXISTS _import_study_projects');
  sql.exec('DROP TABLE IF EXISTS _import_consents');
}

function keyExists(
  sql: SqlStorage,
  family: BackupFamily,
  row: Record<string, string | number | null>,
  formatVersion: number,
): boolean {
  const table = importTargetTable(family.name, formatVersion);
  if (!tableExists(sql, table)) return false;
  const clause = family.key.map((column) => `${column} = ?`).join(' AND ');
  return sql
    .exec(`SELECT 1 AS present FROM ${table} WHERE ${clause} LIMIT 1`, ...family.key.map((column) => row[column]))
    .toArray().length > 0;
}

const REFERENCE_CHECKS: ReadonlyArray<{ name: string; query: string }> = [
  { name: 'interviews.study_id', query: `SELECT COUNT(*) AS n FROM interviews c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'analysis.interview_id', query: `SELECT COUNT(*) AS n FROM analysis c WHERE NOT EXISTS (SELECT 1 FROM interviews p WHERE p.id = c.interview_id)` },
  { name: 'analysis_jobs.interview_id', query: `SELECT COUNT(*) AS n FROM analysis_jobs c WHERE NOT EXISTS (SELECT 1 FROM interviews p WHERE p.id = c.interview_id)` },
  { name: 'aggregates.study_id', query: `SELECT COUNT(*) AS n FROM aggregates c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'participant_links.study_id', query: `SELECT COUNT(*) AS n FROM participant_links c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'exploration_answers.study_id', query: `SELECT COUNT(*) AS n FROM exploration_answers c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'exploration_answers.sources', query: `SELECT COUNT(*) AS n FROM exploration_answers a, json_each(a.record_json, '$.scope.sources') s WHERE NOT EXISTS
      (SELECT 1 FROM interviews i WHERE i.id = json_extract(s.value, '$.interviewId') AND i.study_id = a.study_id)` },
  { name: 'project_members.project_id', query: `SELECT COUNT(*) AS n FROM project_members c WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id)` },
  { name: 'project_members.person_id', query: `SELECT COUNT(*) AS n FROM project_members c WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.person_id)` },
  { name: 'study_revisions.study_id', query: `SELECT COUNT(*) AS n FROM study_revisions c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'sessions.study_id', query: `SELECT COUNT(*) AS n FROM sessions c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'turns.session_digest', query: `SELECT COUNT(*) AS n FROM turns c WHERE NOT EXISTS (SELECT 1 FROM sessions p WHERE p.id_digest = c.session_digest)` },
  { name: 'turn_attempts.session_digest', query: `SELECT COUNT(*) AS n FROM turn_attempts c WHERE NOT EXISTS (SELECT 1 FROM sessions p WHERE p.id_digest = c.session_digest)` },
  { name: 'analysis_runs.study_id', query: `SELECT COUNT(*) AS n FROM analysis_runs c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'analysis_runs.spec_revision', query: `SELECT COUNT(*) AS n FROM analysis_runs a
      WHERE NOT EXISTS (
        SELECT 1 FROM study_revisions r
        WHERE r.study_id = a.study_id AND r.revision = a.spec_revision
      )` },
  { name: 'run_sources.run_id', query: `SELECT COUNT(*) AS n FROM run_sources c WHERE NOT EXISTS (SELECT 1 FROM analysis_runs p WHERE p.id = c.run_id)` },
  { name: 'readings.interview_id', query: `SELECT COUNT(*) AS n FROM readings c WHERE NOT EXISTS (SELECT 1 FROM interviews p WHERE p.id = c.interview_id)` },
  { name: 'cross_case_readings.study_id', query: `SELECT COUNT(*) AS n FROM cross_case_readings c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'passages.interview_id', query: `SELECT COUNT(*) AS n FROM passages c WHERE NOT EXISTS (SELECT 1 FROM interviews p WHERE p.id = c.interview_id)` },
  { name: 'passages.reading_id', query: `SELECT COUNT(*) AS n FROM passages c WHERE c.reading_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM readings p WHERE p.id = c.reading_id)` },
  { name: 'memos.study_id', query: `SELECT COUNT(*) AS n FROM memos c WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  // What makes a 6.0 record readable: each name it holds points at the record it means.
  { name: 'studies.project_id', query: `SELECT COUNT(*) AS n FROM studies c WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id)` },
  { name: 'studies.revision', query: `SELECT COUNT(*) AS n FROM studies c WHERE NOT EXISTS (SELECT 1 FROM study_revisions r WHERE r.study_id = c.id AND r.revision = c.revision)` },
  { name: 'studies.next_interview_number', query: `SELECT COUNT(*) AS n FROM studies c
      WHERE c.next_interview_number <= (SELECT MAX(i.number) FROM interviews i WHERE i.study_id = c.id)` },
  { name: 'study_revisions.created_by', query: `SELECT COUNT(*) AS n FROM study_revisions c WHERE c.created_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.created_by)` },
  { name: 'sessions.link_id', query: `SELECT COUNT(*) AS n FROM sessions c
      WHERE NOT EXISTS (SELECT 1 FROM participant_links l WHERE l.id = c.link_id AND l.study_id = c.study_id)` },
  { name: 'sessions.revision', query: `SELECT COUNT(*) AS n FROM sessions c
      WHERE NOT EXISTS (SELECT 1 FROM study_revisions r WHERE r.study_id = c.study_id AND r.revision = c.revision)` },
  { name: 'interviews.session_digest', query: `SELECT COUNT(*) AS n FROM interviews c WHERE c.session_digest IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id_digest = c.session_digest AND s.study_id = c.study_id AND s.ended_at IS NOT NULL)` },
  { name: 'analysis_runs.interview_id', query: `SELECT COUNT(*) AS n FROM analysis_runs c WHERE c.interview_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM interviews i WHERE i.id = c.interview_id AND i.study_id = c.study_id)` },
  { name: 'run_sources.interview_id', query: `SELECT COUNT(*) AS n FROM run_sources c WHERE NOT EXISTS
      (SELECT 1 FROM analysis_runs r JOIN interviews i ON i.study_id = r.study_id WHERE r.id = c.run_id AND i.id = c.interview_id)` },
  { name: 'run_sources.passage_id', query: `SELECT COUNT(*) AS n FROM run_sources c WHERE c.passage_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM passages p WHERE p.id = c.passage_id AND p.interview_id = c.interview_id)` },
  { name: 'readings.run_id', query: `SELECT COUNT(*) AS n FROM readings c WHERE NOT EXISTS
      (SELECT 1 FROM analysis_runs r WHERE r.id = c.run_id AND r.kind = 'reading' AND r.interview_id = c.interview_id)` },
  { name: 'cross_case_readings.run_id', query: `SELECT COUNT(*) AS n FROM cross_case_readings c WHERE NOT EXISTS
      (SELECT 1 FROM analysis_runs r WHERE r.id = c.run_id AND r.kind = 'crossCase' AND r.study_id = c.study_id)` },
  { name: 'passages.reading_interview', query: `SELECT COUNT(*) AS n FROM passages c WHERE c.reading_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM readings r WHERE r.id = c.reading_id AND r.interview_id = c.interview_id)` },
  { name: 'passages.added_by', query: `SELECT COUNT(*) AS n FROM passages c WHERE c.added_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.added_by)` },
  { name: 'researcher_decisions.author_id', query: `SELECT COUNT(*) AS n FROM researcher_decisions c
      WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.author_id)` },
  { name: 'memos.author_id', query: `SELECT COUNT(*) AS n FROM memos c WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.author_id)` },
  { name: 'exploration_answers.parent', query: `SELECT COUNT(*) AS n FROM exploration_answers a WHERE json_extract(a.record_json, '$.parentAnswerId') IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM exploration_answers p WHERE p.id = json_extract(a.record_json, '$.parentAnswerId') AND p.study_id = a.study_id)` },
  { name: 'interviews.imported', query: `SELECT COUNT(*) AS n FROM interviews c WHERE c.record_json IS NULL AND c.session_digest IS NULL
      AND NOT EXISTS (SELECT 1 FROM imported_interviews p WHERE p.interview_id = c.id AND p.study_id = c.study_id)` },
  { name: 'imported_interviews.interview_id', query: `SELECT COUNT(*) AS n FROM imported_interviews c
      WHERE NOT EXISTS (SELECT 1 FROM interviews p WHERE p.id = c.interview_id AND p.study_id = c.study_id AND p.record_json IS NULL AND p.session_digest IS NULL)` },
  { name: 'imported_interviews.study_id', query: `SELECT COUNT(*) AS n FROM imported_interviews c
      WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'imported_interviews.imported_by', query: `SELECT COUNT(*) AS n FROM imported_interviews c
      WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.imported_by)` },
  { name: 'imported_interviews.participant_turn', query: `SELECT COUNT(*) AS n FROM imported_interviews c
      WHERE NOT EXISTS (SELECT 1 FROM imported_turns t WHERE t.interview_id = c.interview_id AND t.role = 'participant')` },
  { name: 'imported_turns.interview_id', query: `SELECT COUNT(*) AS n FROM imported_turns c
      WHERE NOT EXISTS (SELECT 1 FROM imported_interviews p WHERE p.interview_id = c.interview_id)` },
  { name: 'study_stimuli.study_id', query: `SELECT COUNT(*) AS n FROM study_stimuli c
      WHERE NOT EXISTS (SELECT 1 FROM studies p WHERE p.id = c.study_id)` },
  { name: 'study_stimuli.created_by', query: `SELECT COUNT(*) AS n FROM study_stimuli c
      WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.id = c.created_by)` },
  { name: 'study_revisions.stimulus', query: `SELECT COUNT(*) AS n FROM study_revisions r
      WHERE json_extract(r.protocol_json, '$.stimulus.source.kind') = 'html'
        AND NOT EXISTS (
          SELECT 1 FROM study_stimuli s
           WHERE s.study_id = r.study_id
             AND s.id = json_extract(r.protocol_json, '$.stimulus.source.stimulusId')
             AND s.sha256 = json_extract(r.protocol_json, '$.stimulus.source.sha256')
        )` },
  { name: 'session_stimulus_events.session_digest', query: `SELECT COUNT(*) AS n FROM session_stimulus_events c
      WHERE NOT EXISTS (SELECT 1 FROM sessions p WHERE p.id_digest = c.session_digest)` },
  { name: 'session_stimulus_events.for_seq', query: `SELECT COUNT(*) AS n FROM session_stimulus_events c
      WHERE NOT EXISTS (
        SELECT 1 FROM turns t
         WHERE t.session_digest = c.session_digest AND t.seq = c.for_seq AND t.role = 'participant'
      )` },
];

const LEGACY_STUDY_PROJECT_CHECKS: ReadonlyArray<{ name: string; query: string }> = [
  { name: 'study_projects.study_id', query: `SELECT COUNT(*) AS n FROM _import_study_projects c WHERE NOT EXISTS (SELECT 1 FROM _import_studies p WHERE p.id = c.study_id)` },
  { name: 'study_projects.project_id', query: `SELECT COUNT(*) AS n FROM _import_study_projects c WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id)` },
  { name: 'study_projects.fenced', query: `SELECT COUNT(*) AS n FROM _import_study_projects c WHERE EXISTS (SELECT 1 FROM deletion_fences f WHERE f.kind = 'study' AND f.target_id = c.study_id)` },
];

/** Converts staged format 1..5 rows into Schema 6 inside the finalize transaction. */
function convertLegacyImport(ws: WorkspaceContext, schemaVersion: number, now: number): { error: Record<string, number> } | { revokedLinks: number } {
  const { sql } = ws;
  ensureLegacyStagingTables(sql);
  const studyProjectErrors: Record<string, number> = {};
  for (const check of LEGACY_STUDY_PROJECT_CHECKS) {
    const count = sql.exec<{ n: number }>(check.query).one().n;
    if (count > 0) studyProjectErrors[check.name] = count;
  }
  if (Object.keys(studyProjectErrors).length > 0) return { error: studyProjectErrors };

  const revokedLinks = schemaVersion < LINK_REVOCATION_SCHEMA
    ? sql.exec(
        `UPDATE participant_links
            SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
          WHERE revoked_at IS NULL
            AND study_revision < (SELECT revision FROM _import_studies WHERE _import_studies.id = participant_links.study_id)`,
      ).rowsWritten
    : 0;

  sql.exec(
    `UPDATE _import_studies SET project_id = (
       SELECT sp.project_id FROM _import_study_projects sp JOIN projects p ON p.id = sp.project_id WHERE sp.study_id = _import_studies.id
     ) WHERE project_id IS NULL`,
  );
  if (sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM _import_studies WHERE project_id IS NULL`).one().n > 0) {
    const projectId = crypto.randomUUID();
    sql.exec(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`, projectId, UNFILED_PROJECT_NAME, now, now);
    sql.exec(`UPDATE _import_studies SET project_id = ? WHERE project_id IS NULL`, projectId);
  }

  const inputs = conversionInputsFromEnv(ws.env);
  type LegacyStudy = {
    id: string;
    config_json: string | null;
    revision: number;
    created_at: number;
    updated_at: number;
    sample_fixture: number;
    project_id: string;
    collecting: string;
    next_interview_number: number;
  };
  for (const row of sql.exec<LegacyStudy>(`SELECT * FROM _import_studies ORDER BY id`).toArray()) {
    if (row.config_json !== null) {
      const config = JSON.parse(row.config_json) as StudyConfig;
      const protocol = inputs.upgradeProtocol(config, {
        defaultModel: inputs.defaultModel,
        transport: inputs.transport,
        readingLanguage: inputs.readingLanguage,
      });
      const revision = row.revision + 1;
      const collecting = config.linksEnabled === false || storedModelOf(config) === null ? 'paused' : 'open';
      sql.exec(
        `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, ?, ?, NULL, ?)`,
        row.id, revision, now, JSON.stringify(protocol),
      );
      sql.exec(
        `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, revision, row.created_at, row.updated_at, row.sample_fixture, row.project_id, collecting, row.next_interview_number,
      );
    } else {
      sql.exec(
        `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.revision, row.created_at, row.updated_at, row.sample_fixture, row.project_id, row.collecting, row.next_interview_number,
      );
    }
  }

  for (const { id } of sql.exec<{ id: string }>(`SELECT id FROM studies ORDER BY id`).toArray()) {
    sql.exec(
      `UPDATE interviews SET number = numbered.n
         FROM (SELECT i.id, ROW_NUMBER() OVER (ORDER BY i.created_at, i.id) - 1
                      + (SELECT next_interview_number FROM studies WHERE id = ?) AS n
                 FROM interviews i WHERE i.study_id = ? AND i.number IS NULL) AS numbered
        WHERE interviews.id = numbered.id`,
      id, id,
    );
    sql.exec(
      `UPDATE studies SET next_interview_number = MAX(next_interview_number,
         1 + COALESCE((SELECT MAX(number) FROM interviews WHERE study_id = ?), 0)) WHERE id = ?`,
      id, id,
    );
  }
  dropLegacyStagingTables(sql);
  return { revokedLinks };
}

/** Records whose stored JSON a reader cannot use: a version whose protocol does not project, a key that is not its target's. */
function unreadableRecords(sql: SqlStorage): Record<string, number> {
  const failing = (rows: Iterable<Record<string, unknown>>, readable: (row: Record<string, unknown>) => boolean) => {
    let count = 0;
    for (const row of rows) {
      try {
        if (!readable(row)) count += 1;
      } catch {
        count += 1;
      }
    }
    return count;
  };
  const keyed = (row: Record<string, unknown>) =>
    targetKey(JSON.parse(row.target_json as string) as MemoTarget | DecisionTarget) === row.target_key;
  return {
    'study_revisions.protocol_json': failing(sql.exec('SELECT protocol_json FROM study_revisions'), (row) => {
      const stored: unknown = JSON.parse(row.protocol_json as string);
      return !!stored && typeof stored === 'object' && !!projectProtocol(stored);
    }),
    'researcher_decisions.target_key': failing(sql.exec('SELECT target_key, target_json FROM researcher_decisions'), keyed),
    'memos.target_key': failing(sql.exec('SELECT target_key, target_json FROM memos'), keyed),
  };
}

/** What a restore of this store would refuse: each reference that names nothing, and each record no reader can use, by count. */
export function danglingReferences(sql: SqlStorage): Record<string, number> {
  const dangling: Record<string, number> = {};
  for (const check of REFERENCE_CHECKS) {
    const count = sql.exec<{ n: number }>(check.query).one().n;
    if (count > 0) dangling[check.name] = count;
  }
  for (const [name, count] of Object.entries(unreadableRecords(sql))) if (count > 0) dangling[name] = count;
  return dangling;
}

/** Returning a refusal would commit the conversion. Carry it out through the transaction's rollback path. */
class FinalizeRefusal extends Error {
  constructor(readonly outcome: Rpc.BackupImportOutcome) { super('Import not finalized'); }
}

function finalizeImport(ws: WorkspaceContext, manifest: BackupManifest, manifestDigest: string, now: number): Rpc.BackupImportOutcome {
  const accepted = acceptedChunks(ws.sql);
  const expectedFamilies = backupFamiliesForVersion(manifest.formatVersion) ?? BACKUP_FAMILY_NAMES;
  for (const familyName of expectedFamilies) {
    const described = manifest.families.find((candidate) => candidate.name === familyName)
      ?? { count: 0, chunks: [] };
    const chunks = (accepted.get(familyName) ?? []).slice().sort((a, b) => a.index - b.index);
    if (chunks.length !== described.chunks.length || chunks.some((chunk, position) => chunk.index !== position)) {
      return reject('chunk-missing', { [`${familyName}.chunks`]: chunks.length, [`${familyName}.expected`]: described.chunks.length });
    }
    const imported = chunks.reduce((sum, chunk) => sum + chunk.rows, 0);
    const expected = described.count;
    if (imported !== expected) return reject('count-mismatch', { [`${familyName}.expected`]: expected, [`${familyName}.imported`]: imported });
    const table = importTargetTable(familyName, manifest.formatVersion);
    const stored = familyName === 'workspace_meta' ? imported : tableExists(ws.sql, table) ? countRows(ws.sql, table) : 0;
    if (stored !== expected) return reject('count-mismatch', { [`${familyName}.expected`]: expected, [`${familyName}.stored`]: stored });
  }
  let revokedLinks = 0;
  if (manifest.formatVersion < 6) {
    const converted = convertLegacyImport(ws, manifest.schemaVersion, now);
    if ('error' in converted) return reject('reference-invalid', converted.error);
    revokedLinks = converted.revokedLinks;
  }
  const dangling = danglingReferences(ws.sql);
  if (Object.keys(dangling).length > 0) return reject('reference-invalid', dangling);
  const counts = Object.fromEntries(manifest.families.map((family) => [family.name, family.count]));
  audit(ws.sql, now, 'import.finalize', { manifestDigest, counts, revokedLinks });
  logOperator('backup.import');
  return { status: 'finalized', counts };
}

export async function importBackupChunk(ws: WorkspaceContext, input: Rpc.BackupImportInput): Promise<Rpc.BackupImportOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    if (checked.meta.maintenanceState !== 'recovery') return { status: 'not-recovery' };
    if (!isSafeCount(input?.now)) return reject('request-invalid');
    const presented = input.manifest as unknown;
    if (!presented || typeof presented !== 'object') return reject('manifest-invalid');
    const presentedVersion = (presented as { formatVersion?: unknown }).formatVersion;
    if (backupFamiliesForVersion(presentedVersion) === null) return reject('format-unsupported');
    // The complete manifest (watermark, export time and every chunk
    // descriptor): an import is bound to exactly one backup file.
    const manifest = manifestFromImport(presented);
    if (!manifest) return reject('manifest-invalid');
    // An older backup restores into this build's schema, never into a newer one this build only reads.
    const storedVersion = storedSchemaVersion(ws.sql);
    if (storedVersion !== CURRENT_SCHEMA_VERSION || manifest.schemaVersion > storedVersion) return reject('schema-unsupported');
    if (!isValidWorkspaceId(manifest.sourceWorkspaceId)) return reject('manifest-invalid');
    const chunk = input.chunk;
    if ((chunk === null || chunk === undefined) === !input.finalize) return reject('request-invalid');

    // Asynchronous digests first; everything after this is synchronous SQL.
    const manifestDigest = await backupManifestDigest(manifest);
    let family: BackupFamily | null = null;
    let computed: string | null = null;
    if (chunk) {
      family = backupFamily(chunk.family);
      if (!family) return reject('family-unknown');
      if (!isSafeCount(chunk.index) || !Array.isArray(chunk.rows) || typeof chunk.sha256 !== 'string') {
        return reject('chunk-invalid');
      }
      if (chunk.rows.length === 0 || chunk.rows.length > BACKUP_MAX_CHUNK_ROWS) {
        return reject('chunk-invalid', { rows: chunk.rows.length });
      }
      computed = await chunkChecksum(chunk.rows);
    }

    return ws.storage.transactionSync((): Rpc.BackupImportOutcome => {
      const meta = readMeta(ws.sql);
      if (!meta) return { status: 'unavailable' };
      if (meta.maintenanceState !== 'recovery') return { status: 'not-recovery' };
      const progress = importProgress(ws.sql);
      if (progress.status !== 'none' && progress.manifestDigest !== manifestDigest) return reject('manifest-mismatch');

      if (input.finalize) {
        if (progress.status === 'none') return reject('chunk-missing', { chunks: 0 });
        if (progress.status === 'finalized') return { status: 'finalized', counts: progress.counts };
        const outcome = finalizeImport(ws, manifest, manifestDigest, input.now);
        if (outcome.status !== 'finalized') throw new FinalizeRefusal(outcome);
        return outcome;
      }
      if (!chunk || !family || computed === null) return reject('request-invalid');

      const previous = acceptedChunk(ws.sql, family.name, chunk.index);
      if (previous) {
        return previous.sha256 === chunk.sha256 && computed === chunk.sha256
          ? { status: 'accepted', family: family.name, index: chunk.index, duplicate: true }
          : reject('chunk-conflict', { rows: chunk.rows.length });
      }
      if (progress.status === 'finalized') return reject('import-finalized');
      if (progress.status === 'none') {
        if (!workspaceIsEmpty(ws.sql)) return { status: 'not-empty' };
        // The source identity and epoch arrive first; nothing else may precede them.
        if (family.name !== 'workspace_meta') return reject('family-order');
      }
      if (computed !== chunk.sha256) return reject('checksum-mismatch', { rows: chunk.rows.length });
      const invalidRows = chunk.rows
        .filter((row) => !isValidBackupRow(family, row, manifest.formatVersion) || !rowIdentityValid(family, row)).length;
      if (invalidRows > 0) return reject('row-invalid', { rows: chunk.rows.length, invalid: invalidRows });
      const rows = chunk.rows as Array<Record<string, string | number | null>>;
      const oversized = rows.filter((row) => !rowWithinLimits(family, row, manifest.formatVersion)).length;
      if (oversized > 0) {
        logOperator('backup.import', 'too-large');
        return { status: 'rejected', errorClass: 'row-too-large', counts: { rows: rows.length, oversized } };
      }
      // Every chunk must be the one the manifest describes at (family, index).
      const descriptor = manifest.families.find((candidate) => candidate.name === family.name)?.chunks[chunk.index];
      if (!descriptor) return reject('chunk-unexpected', { rows: rows.length });
      if (descriptor.sha256 !== chunk.sha256) return reject('checksum-mismatch', { rows: rows.length });
      if (descriptor.rows !== rows.length) return reject('count-mismatch', { rows: rows.length, expected: descriptor.rows });

      // Every refusal happens before the first write: a returned rejection
      // still commits the surrounding transaction.
      if (family.name === 'workspace_meta') {
        const source = rows[0];
        if (rows.length !== 1 || chunk.index !== 0) return reject('chunk-invalid', { rows: rows.length });
        if (source.workspace_id !== manifest.sourceWorkspaceId) return reject('identity-mismatch');
        if (source.maintenance_version !== manifest.watermark.maintenanceVersion || source.mutation_seq !== manifest.watermark.mutationSeq) {
          return reject('watermark-changed');
        }
        if (!isValidRecoveryEpoch(source.activated_epoch) || !isMaintenanceState(source.maintenance_state)) {
          return reject('row-invalid', { rows: 1, invalid: 1 });
        }
        // Restored jobs must stay inert until a controlled activation
        // reconciles them, which requires a newly deployed external epoch.
        if (source.activated_epoch === ws.env.ANALYSIS_RECOVERY_EPOCH) return reject('epoch-not-rotated');
      } else {
        const keys = new Set<string>();
        for (const row of rows) {
          const key = JSON.stringify(family.key.map((column) => row[column]));
          if (keys.has(key) || keyExists(ws.sql, family, row, manifest.formatVersion)) {
            return reject('duplicate-identity', { rows: rows.length });
          }
          keys.add(key);
        }
      }

      if (progress.status === 'none') {
        if (manifest.formatVersion < 6) ensureLegacyStagingTables(ws.sql);
        audit(ws.sql, input.now, 'import.begin', {
          manifestDigest,
          formatVersion: manifest.formatVersion,
          schemaVersion: manifest.schemaVersion,
          sourceWorkspaceId: manifest.sourceWorkspaceId,
          counts: Object.fromEntries(manifest.families.map((described) => [described.name, described.count])),
        });
      }
      if (family.name === 'workspace_meta') {
        // Keep this object's identity and held state; adopt the source epoch so
        // the deployment's new epoch mismatches until activation.
        ws.sql.exec(
          `UPDATE workspace_meta
              SET activated_epoch = ?, mutation_seq = MAX(mutation_seq, ?) + 1, updated_at = ?
            WHERE singleton = 1`,
          rows[0].activated_epoch,
          rows[0].mutation_seq,
          input.now,
        );
      } else {
        if (manifest.formatVersion < 6 && LEGACY_STAGE_FAMILIES.has(family.name)) {
          ensureLegacyStagingTables(ws.sql);
        }
        // A column newer than the backup takes its default, or the value 5.x rows were given by migration 5.
        const filled: Array<Record<string, string | number | null>> = family.name === 'participant_links' && manifest.formatVersion < 5
          ? rows.map((row) => ({ ...row, label: defaultLinkLabel(row.created_at as number) }))
          : rows;
        const columns = Object.keys(filled[0] ?? {});
        const targetTable = importTargetTable(family.name, manifest.formatVersion);
        const statement = `INSERT INTO ${targetTable} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
        for (const row of filled) ws.sql.exec(statement, ...columns.map((column) => row[column]));
        // Imported rows change what a backup or researcher export taken in
        // recovery would read: the watermark must move with them.
        bumpMutationSeq(ws.sql, input.now);
      }
      audit(ws.sql, input.now, 'import.chunk', { family: family.name, index: chunk.index, sha256: chunk.sha256, rows: rows.length });
      return { status: 'accepted', family: family.name, index: chunk.index, duplicate: false };
    });
  } catch (error) {
    if (error instanceof FinalizeRefusal) return error.outcome;
    // The chunk's transaction rolled back. A constraint violation is a
    // property of the rows; anything else leaves the outcome unknown, and a
    // replay of the same (family, index) is safe either way.
    if (error instanceof Error && error.message.includes('SQLITE_CONSTRAINT')) return reject('row-invalid');
    return { status: 'unavailable' };
  }
}

// ---------- Recovery-epoch activation ----------

function epochSuperseded(sql: SqlStorage, epoch: string): boolean {
  return sql
    .exec(
      `SELECT 1 AS superseded FROM operator_audit
        WHERE action = 'epoch.activate' AND json_extract(detail_json, '$.from') = ? LIMIT 1`,
      epoch,
    )
    .toArray().length > 0;
}

export async function activateRecoveryEpoch(ws: WorkspaceContext, input: Rpc.ActivateEpochInput): Promise<Rpc.ActivateEpochOutcome> {
  try {
    // Identity only: activation is the one path that runs while gate()
    // reports recovery-epoch-mismatch.
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    const configured = ws.env.ANALYSIS_RECOVERY_EPOCH;
    if (!isValidRecoveryEpoch(configured)) return { status: 'held', reason: 'recovery-epoch-mismatch' };
    if (!isSafeCount(input?.now) || typeof input.expectedActivatedEpoch !== 'string') return { status: 'conflict' };
    const now = input.now;
    return ws.storage.transactionSync((): Rpc.ActivateEpochOutcome => {
      const meta = readMeta(ws.sql);
      if (!meta) return { status: 'unavailable' };
      if (meta.activatedEpoch === configured) return { status: 'already-active' };
      if (meta.maintenanceState !== 'recovery') return { status: 'not-recovery' };
      if (input.expectedActivatedEpoch !== meta.activatedEpoch) return { status: 'conflict' };
      // A half-imported workspace could still receive restored jobs after
      // activation; activation waits for the import to finalize.
      if (importProgress(ws.sql).status === 'in-progress') return { status: 'conflict' };
      // Rolling the configured epoch back to one this object already replaced
      // is forbidden. Defense in depth: a point-in-time restore also
      // rewinds this audit history.
      if (epochSuperseded(ws.sql, configured)) {
        logOperator('epoch.activate', 'epoch-mismatch');
        return { status: 'conflict' };
      }
      // Restored start markers may have been rewound: every nonterminal
      // generation's paid outcome is uncertain, so none resumes automatically.
      const legacyJobs = retireLegacyAnalysis(ws.sql, now);
      const restoredRuns = runsInStates(ws.sql, ['pending', 'claimed', 'started']);
      for (const run of restoredRuns) settleRunRecoveryRequired(ws.sql, run, now);
      // A restored notebook reservation may have reached its provider before
      // the snapshot. Never resume or repeat it automatically. A signed,
      // known-result receipt can still settle this exact attempt save-only.
      const reconciledExplorations = classifyExplorations(ws.sql, now, 'restored-attempt');
      const reconciledJobs = legacyJobs + restoredRuns.length;
      ws.sql.exec(`UPDATE workspace_meta SET activated_epoch = ?, updated_at = ? WHERE singleton = 1`, configured, now);
      // workspace_meta changed: a backup taken in recovery must see a new watermark.
      bumpMutationSeq(ws.sql, now);
      audit(ws.sql, now, 'epoch.activate', { from: meta.activatedEpoch, to: configured, reconciledJobs,
        ...(reconciledExplorations ? { reconciledExplorations } : {}) });
      logOperator('epoch.activate');
      return { status: 'activated', reconciledJobs };
    });
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------- Point-in-time restore ----------

/** The storage methods a point-in-time restore uses: the object's own storage in production. */
export type PointInTimeStorage = Pick<DurableObjectStorage, 'getBookmarkForTime' | 'onNextSessionRestoreBookmark'>;

function restoreRefusal(ws: WorkspaceContext, input: Rpc.RestoreBookmarkInput): Rpc.RestoreBookmarkOutcome | null {
  const meta = readMeta(ws.sql);
  if (!meta) return { status: 'unavailable' };
  if (meta.maintenanceState !== input.expectedState || meta.maintenanceVersion !== input.expectedVersion) {
    return { status: 'conflict', state: meta.maintenanceState, version: meta.maintenanceVersion };
  }
  if (meta.maintenanceState !== 'frozen' && meta.maintenanceState !== 'recovery') {
    return { status: 'not-held', state: meta.maintenanceState, version: meta.maintenanceVersion };
  }
  // The restored database carries an older activated epoch. Only a
  // deployment already bound to a new, never-activated epoch keeps its
  // writes, alarms and consumer callbacks inert until controlled activation.
  const configured = ws.env.ANALYSIS_RECOVERY_EPOCH;
  if (!isValidRecoveryEpoch(configured) || configured === meta.activatedEpoch || epochSuperseded(ws.sql, configured)) {
    logOperator('restore.schedule', 'epoch-mismatch');
    return { status: 'epoch-not-rotated' };
  }
  return null;
}

/**
 * Schedules a point-in-time restore of this object's storage for its next
 * session; the caller restarts the object after replying.
 * Every refusal happens before any point-in-time storage call: the request
 * names exactly one bookmark or one time inside the platform's 30-day window
 * (never ahead of the object's clock), the workspace is `frozen` or
 * `recovery` at exactly the expected state and version (a replay after the
 * restore meets the restored version and conflicts), and the configured epoch
 * was rotated first (restoreRefusal).
 */
export async function restoreToBookmark(
  ws: WorkspaceContext,
  input: Rpc.RestoreBookmarkInput,
  pitr: PointInTimeStorage,
): Promise<Rpc.RestoreBookmarkOutcome> {
  try {
    if (!isMaintenanceState(input?.expectedState) || !isSafeCount(input.expectedVersion) || !isSafeCount(input.now)) {
      return { status: 'invalid-request' };
    }
    const byBookmark = input.bookmark !== null && input.bookmark !== undefined;
    const byTime = input.at !== null && input.at !== undefined;
    if (byBookmark === byTime) return { status: 'invalid-request' };
    if (byBookmark && !isRestoreBookmark(input.bookmark)) return { status: 'invalid-request' };
    if (byTime) {
      const objectNow = Date.now();
      if (!isSafeCount(input.at) || input.at > objectNow || input.at < objectNow - RESTORE_WINDOW_MS) {
        return { status: 'invalid-request' };
      }
    }
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    const refused = restoreRefusal(ws, input);
    if (refused) return refused;

    let bookmark: string;
    try {
      bookmark = byTime ? await pitr.getBookmarkForTime(input.at as number) : (input.bookmark as string);
    } catch {
      logOperator('restore.schedule', 'unavailable');
      return { status: 'bookmark-refused' };
    }
    if (!isRestoreBookmark(bookmark)) {
      logOperator('restore.schedule', 'unavailable');
      return { status: 'bookmark-refused' };
    }
    // The lookup yielded to the runtime: the preconditions must still hold.
    const changed = restoreRefusal(ws, input);
    if (changed) return changed;

    let undoBookmark: string;
    try {
      undoBookmark = await pitr.onNextSessionRestoreBookmark(bookmark);
    } catch {
      logOperator('restore.schedule', 'unavailable');
      return { status: 'bookmark-refused' };
    }
    logOperator('restore.schedule');
    return { status: 'scheduled', bookmark, undoBookmark: String(undoBookmark) };
  } catch {
    return { status: 'unavailable' };
  }
}
