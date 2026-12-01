// Maintenance modes, operator status, in-flight classification,
// recovery-epoch activation and the point-in-time restore entry point in the
// real WorkspaceStore.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { gate, type OperationClass, type WorkspaceContext, type WorkspaceEnv } from '../../cloudflare/workspace/context';
import type { RestoreBookmarkInput, RestoreBookmarkOutcome } from '../../cloudflare/workspace/rpcTypes';
import type { MaintenanceState } from '../../src/lib/storage/types';
import { CURRENT_SCHEMA_VERSION } from '../../cloudflare/workspace/schema';
import { makeProtocol } from '../fixtures/protocol';
import { testEnv, workspaceStub } from './helpers';

const NOW = Date.now();
const OLD_EPOCH = `ep_${'0'.repeat(31)}f`;
const CONTENT_MARKER = 'synthetic-participant-speech-c41d';
const STATES: MaintenanceState[] = ['open', 'draining', 'frozen', 'recovery'];
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_ID = 'person-owner';
const OWNER_ACTOR = { kind: 'person', email: 'owner@uni.example' } as const;

type Sql = SqlStorage;

async function withSql<T>(run: (sql: Sql) => T): Promise<T> {
  return runInDurableObject(workspaceStub(), (_instance, state) => run(state.storage.sql));
}

function runId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function insertStudy(sql: Sql, id: string): void {
  sql.exec(
    `INSERT INTO people (id, email, name, installation_owner, created_at) VALUES (?, ?, 'Owner', 1, ?)`,
    OWNER_ID, OWNER_ACTOR.email, NOW,
  );
  sql.exec(
    `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Synthetic project', ?, ?)`,
    PROJECT_ID, NOW, NOW,
  );
  sql.exec(
    `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')`,
    PROJECT_ID, OWNER_ID,
  );
  sql.exec(
    `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
     VALUES (?, 1, ?, ?, 0, ?, 'open', 100)`,
    id, NOW, NOW, PROJECT_ID,
  );
  sql.exec(
    `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json)
     VALUES (?, 1, ?, ?, ?)`,
    id, NOW, OWNER_ID, JSON.stringify(makeProtocol({ name: 'Synthetic' })),
  );
}

type RunState = 'pending' | 'claimed' | 'started' | 'complete' | 'recovery-required';

/** One 6.0 interview with one reading run at generation 1. */
function seedRun(sql: Sql, n: number, state: RunState, options: { epoch?: string; allocatedAt?: number; nextDueAt?: number | null } = {}): string {
  const interviewId = `iv-${n}`;
  const id = runId(n);
  const epoch = options.epoch ?? testEnv.ANALYSIS_RECOVERY_EPOCH;
  const linkId = String(n).padStart(64, 'a');
  const sessionDigest = String(n).padStart(64, 'b');

  sql.exec(
    `INSERT INTO participant_links (id, study_id, label, created_at) VALUES (?, 'study-ops', 'Link', ?)`,
    linkId, NOW,
  );
  sql.exec(
    `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
     VALUES (?, 'study-ops', ?, 1, 'en', ?, ?, ?, ?, 'finished')`,
    sessionDigest, linkId, NOW, NOW, NOW + 3_600_000, NOW,
  );
  sql.exec(
    `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json) VALUES
     (?, 1, ?, 'interviewer', 'Prompt', NULL, '{"covered":[],"revisit":[],"profile":[],"concludes":false}'),
     (?, 2, ?, 'participant', ?, 'msg-1', NULL)`,
    sessionDigest, NOW, sessionDigest, NOW + 1, CONTENT_MARKER,
  );
  sql.exec(
    `INSERT INTO interviews (id, study_id, created_at, completed_at, sample_fixture, number, session_digest, ending)
     VALUES (?, 'study-ops', ?, ?, 0, ?, ?, 'finished')`,
    interviewId, NOW + n, NOW + n, n, sessionDigest,
  );

  const active = state === 'claimed' || state === 'started';
  const terminal = state === 'complete' || state === 'recovery-required';
  sql.exec(
    `INSERT INTO analysis_runs (id, kind, study_id, interview_id, generation, spec_revision, collection_revision,
       model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts,
       next_due_at, claim_nonce, claimed_at, claim_expires_at, started_at, terminal_at, failure_kind)
     VALUES (?, 'reading', 'study-ops', ?, 1, 1, 1, '{"provider":"openai","model":"gpt-fixture"}', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    id, interviewId, epoch, state, options.allocatedAt ?? NOW, NOW,
    terminal ? 'none' : 'sent',
    options.nextDueAt === undefined ? (terminal ? null : NOW + 3_600_000) : options.nextDueAt,
    active ? `nonce-${n}-abcdefghijklmnop` : null, active ? NOW : null, active ? NOW + 180_000 : null,
    state === 'started' ? NOW : null, terminal ? NOW : null, state === 'recovery-required' ? 'timeout' : null,
  );
  sql.exec(`INSERT INTO run_sources (run_id, ord, interview_id) VALUES (?, 0, ?)`, id, interviewId);
  if (state === 'complete') {
    sql.exec(`INSERT INTO readings (id, interview_id, run_id, summary) VALUES (?, ?, ?, 'Summary.')`, `reading-${n}`, interviewId, id);
  }
  return id;
}

function envelope(n: number, epoch: string) {
  return { workspaceId: testEnv.WORKSPACE_ID, runId: runId(n), recoveryEpoch: epoch };
}

async function reset(): Promise<void> {
  await runInDurableObject(workspaceStub(), async (_instance, state) => {
    const sql = state.storage.sql;
    for (const table of [
      'memos', 'researcher_decisions', 'passages', 'cross_case_readings', 'readings', 'run_sources', 'analysis_runs',
      'turn_attempts', 'turns', 'sessions', 'study_revisions', 'project_members', 'people', 'projects',
      'analysis_jobs', 'analysis', 'interviews', 'aggregates', 'participant_links', 'budget_windows',
      'exploration_answers', 'studies', 'operator_audit',
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
    sql.exec(`UPDATE workspace_meta SET maintenance_state = 'open', maintenance_version = 0, activated_epoch = ?`, testEnv.ANALYSIS_RECOVERY_EPOCH);
    insertStudy(sql, 'study-ops');
    await state.storage.deleteAlarm();
  });
}

async function meta(): Promise<{ maintenance_state: string; maintenance_version: number; activated_epoch: string; mutation_seq: number }> {
  return withSql((sql) => sql
    .exec<{ maintenance_state: string; maintenance_version: number; activated_epoch: string; mutation_seq: number }>(
      `SELECT maintenance_state, maintenance_version, activated_epoch, mutation_seq FROM workspace_meta`,
    )
    .one());
}

async function runRow(id: string) {
  return withSql((sql) => sql
    .exec<{ state: string; claim_nonce: string | null; next_due_at: number | null; dispatch_attempts: number; dispatch_state: string; failure_kind: string | null }>(
      `SELECT state, claim_nonce, next_due_at, dispatch_attempts, dispatch_state, failure_kind FROM analysis_runs WHERE id = ?`,
      id,
    )
    .one());
}

async function auditRows(): Promise<Array<{ action: string; detail: Record<string, unknown> }>> {
  return withSql((sql) => sql
    .exec<{ action: string; detail_json: string }>(`SELECT action, detail_json FROM operator_audit ORDER BY seq`)
    .toArray()
    .map((row) => ({ action: row.action, detail: JSON.parse(row.detail_json) as Record<string, unknown> })));
}

async function transition(from: MaintenanceState, to: MaintenanceState, classifyInFlight?: boolean) {
  const current = await meta();
  return workspaceStub().transitionMaintenance({
    expectedState: from,
    expectedVersion: current.maintenance_version,
    nextState: to,
    classifyInFlight,
    now: Date.now(),
  });
}

let queueSends: unknown[];
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await reset();
  queueSends = [];
  vi.spyOn(testEnv.ANALYSIS_QUEUE, 'send').mockImplementation(async (body: unknown) => {
    queueSends.push(body);
    return { metadata: {} } as QueueSendResponse;
  });
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('network is not available to operator tests');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('operator status', () => {
  it('reports table counts, run states, oldest active age, alarm and epoch without research content', async () => {
    await withSql((sql) => {
      seedRun(sql, 1, 'pending', { allocatedAt: NOW - 60_000 });
      seedRun(sql, 2, 'claimed');
      seedRun(sql, 3, 'started');
      seedRun(sql, 4, 'recovery-required');
      seedRun(sql, 5, 'complete');
    });
    const alarm = NOW + 7_200_000;
    await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.setAlarm(alarm));
    const status = await workspaceStub().operatorStatus();
    expect(status).toMatchObject({
      status: 'ok',
      workspaceId: testEnv.WORKSPACE_ID,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      maintenance: { state: 'open', version: 0 },
      epoch: { activated: testEnv.ANALYSIS_RECOVERY_EPOCH, configuredMatches: true },
      jobs: { pending: 1, claimed: 1, started: 1, recoveryRequired: 1 },
      alarm: { scheduledAt: alarm },
    });
    if (status.status !== 'ok') return;
    expect(status.counts).toMatchObject({ studies: 1, interviews: 5, analysis_runs: 5, readings: 1, workspace_meta: 1 });
    expect(status.jobs.oldestActiveAgeMs).toBeGreaterThanOrEqual(60_000);
    expect(JSON.stringify(status)).not.toContain(CONTENT_MARKER);
  });
});

describe('maintenance transitions', () => {
  it('compare-and-set transitions follow the allowed graph, resolve lost replies and audit without content', async () => {
    const stub = workspaceStub();
    const now = Date.now();
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'frozen', now })).toEqual({ status: 'invalid-transition' });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'open', now })).toEqual({ status: 'invalid-transition' });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'draining', now })).toEqual({ status: 'transitioned', state: 'draining', version: 1 });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'draining', now })).toEqual({ status: 'already', state: 'draining', version: 1 });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'recovery', now })).toEqual({ status: 'conflict', state: 'draining', version: 1 });
    expect(await stub.transitionMaintenance({ expectedState: 'draining', expectedVersion: 1, nextState: 'open', now })).toEqual({ status: 'transitioned', state: 'open', version: 2 });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'draining', now })).toEqual({ status: 'conflict', state: 'open', version: 2 });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: 2, nextState: 'draining', now })).toMatchObject({ status: 'transitioned', version: 3 });
    expect(await stub.transitionMaintenance({ expectedState: 'draining', expectedVersion: 3, nextState: 'frozen', now })).toMatchObject({ status: 'transitioned', version: 4 });
    expect(await stub.transitionMaintenance({ expectedState: 'frozen', expectedVersion: 4, nextState: 'recovery', now })).toMatchObject({ status: 'transitioned', version: 5 });
    expect(await stub.transitionMaintenance({ expectedState: 'recovery', expectedVersion: 5, nextState: 'draining', now })).toEqual({ status: 'invalid-transition' });
    expect(await stub.transitionMaintenance({ expectedState: 'recovery', expectedVersion: 5, nextState: 'frozen', now })).toMatchObject({ status: 'transitioned', version: 6 });
    expect(await stub.transitionMaintenance({ expectedState: 'frozen', expectedVersion: 6, nextState: 'draining', now })).toMatchObject({ status: 'transitioned', version: 7 });

    const rows = await auditRows();
    expect(rows.map((row) => [row.detail.from, row.detail.to, row.detail.version])).toEqual([
      ['open', 'draining', 1], ['draining', 'open', 2], ['open', 'draining', 3], ['draining', 'frozen', 4],
      ['frozen', 'recovery', 5], ['recovery', 'frozen', 6], ['frozen', 'draining', 7],
    ]);
    for (const row of rows) {
      expect(row.action).toBe('maintenance.transition');
      expect(Object.keys(row.detail).sort()).toEqual(['classifiedClaimed', 'classifiedStarted', 'from', 'to', 'version']);
    }
  });

  it('maintenance matrix — draining refuses entry and researcher mutations but keeps active sessions, researcher AI and settlement; frozen and recovery refuse writes; reads stay open', async () => {
    const env = testEnv as unknown as WorkspaceEnv;
    const classes: OperationClass[] = ['read', 'participant-entry', 'participant-session', 'researcher-mutation', 'researcher-ai', 'job-settlement'];
    const expected: Record<MaintenanceState, OperationClass[]> = {
      open: classes,
      draining: ['read', 'participant-session', 'researcher-ai', 'job-settlement'],
      frozen: ['read'],
      recovery: ['read'],
    };
    for (const state of STATES) {
      const allowed = await runInDurableObject(workspaceStub(), (_instance, durable) => {
        durable.storage.sql.exec(`UPDATE workspace_meta SET maintenance_state = ?`, state);
        const ws: WorkspaceContext = { sql: durable.storage.sql, storage: durable.storage, env, objectName: testEnv.WORKSPACE_ID };
        return classes.filter((operation) => gate(ws, operation).ok);
      });
      expect(allowed, state).toEqual(expected[state]);
    }

    await withSql((sql) => seedRun(sql, 10, 'pending'));
    const stub = workspaceStub();
    const linkId = 'c'.repeat(64);
    const counter = { key: 'd'.repeat(64), maximum: 100, windowSeconds: 60 };
    for (const state of STATES) {
      await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = ?`, state));
      const now = Date.now();
      const entry = await stub.enterLink({ linkId, now, presentedSessions: [] });
      const session = await stub.admitTranscription({ sessionDigest: 'e'.repeat(64), budget: { counters: [counter] }, now });
      const mutation = await stub.setCollecting({ actor: OWNER_ACTOR, studyId: 'study-ops', collecting: 'open', now });
      const researcherAi = await stub.admitResearcherAiRequest({ operation: 'greeting', counters: [counter], now });
      const studies = await stub.listStudies({ actor: OWNER_ACTOR, projectId: PROJECT_ID, now });
      const exported = await stub.readExportStudy({ actor: OWNER_ACTOR, studyId: 'study-ops' });
      const held = { status: 'held', reason: 'maintenance' };
      if (state === 'open') {
        expect(entry).toEqual({ status: 'not-found' });
        expect(mutation).not.toMatchObject({ status: 'held' });
      } else {
        expect(entry, state).toEqual(held);
        expect(mutation, state).toEqual(held);
      }
      if (state === 'open' || state === 'draining') {
        expect(session, state).toEqual({ status: 'not-found' });
        expect(researcherAi, state).toEqual({ status: 'admitted' });
      } else {
        expect(session, state).toEqual(held);
        expect(researcherAi, state).toEqual(held);
      }
      expect(studies, state).toMatchObject({ status: 'studies' });
      expect(exported, state).toMatchObject({ status: 'found' });
    }

    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = 'frozen'`));
    const fence = { ...envelope(10, testEnv.ANALYSIS_RECOVERY_EPOCH), claimNonce: 'claim-nonce-0123456789', now: Date.now() };
    expect(await stub.claimRun(fence)).toEqual({ status: 'held', reason: 'maintenance' });
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = 'draining'`));
    expect(await stub.claimRun(fence)).toMatchObject({ status: 'claimed', replayed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('freezing with in-flight attempts requires explicit classification (claimed → pending, started → recovery-required)', async () => {
    const claimed = await withSql((sql) => seedRun(sql, 20, 'claimed'));
    const started = await withSql((sql) => seedRun(sql, 21, 'started'));
    const pending = await withSql((sql) => seedRun(sql, 22, 'pending'));
    expect(await transition('open', 'draining')).toMatchObject({ status: 'transitioned' });
    const before = await meta();
    expect(await transition('draining', 'frozen')).toEqual({ status: 'in-flight', claimed: 1, started: 1 });
    expect((await meta()).maintenance_state).toBe('draining');
    expect((await runRow(claimed)).state).toBe('claimed');

    expect(await transition('draining', 'frozen', true)).toEqual({ status: 'transitioned', state: 'frozen', version: before.maintenance_version + 1 });
    expect(await runRow(claimed)).toMatchObject({ state: 'pending', claim_nonce: null, dispatch_state: 'unsent', dispatch_attempts: 1 });
    expect(await runRow(started)).toMatchObject({ state: 'recovery-required', claim_nonce: null, next_due_at: null, failure_kind: 'timeout' });
    expect((await runRow(pending)).state).toBe('pending');
    expect((await meta()).mutation_seq).toBeGreaterThan(before.mutation_seq);
    const last = (await auditRows()).at(-1)!;
    expect(last.detail).toEqual({ from: 'draining', to: 'frozen', version: before.maintenance_version + 1, classifiedClaimed: 1, classifiedStarted: 1 });

    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = 'draining'`));
    expect(await workspaceStub().startRun({
      ...envelope(20, testEnv.ANALYSIS_RECOVERY_EPOCH), claimNonce: 'nonce-20-abcdefghijklmnop', requiredRemainingMs: 1_000, now: Date.now(),
    })).toEqual({ status: 'stale' });
    expect(queueSends).toEqual([]);
  });

  it('leaving frozen re-arms the alarm by the object clock, in the transition, whatever the caller clock says', async () => {
    const callerNow = Date.now() + 7 * 24 * 3_600_000;
    await withSql((sql) => {
      const overdue = seedRun(sql, 30, 'pending', { nextDueAt: Date.now() - 1_000 });
      sql.exec(`UPDATE analysis_runs SET dispatch_state = 'unsent', dispatch_attempts = 0 WHERE id = ?`, overdue);
      seedRun(sql, 31, 'complete');
      sql.exec(`UPDATE workspace_meta SET maintenance_state = 'frozen', maintenance_version = 9`);
    });
    expect(await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm())).toBeNull();
    expect(await workspaceStub().transitionMaintenance({ expectedState: 'frozen', expectedVersion: 9, nextState: 'open', now: callerNow }))
      .toEqual({ status: 'transitioned', state: 'open', version: 10 });
    const armed = await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm());
    expect(armed === null || armed < callerNow - 24 * 3_600_000).toBe(true);
    if (queueSends.length === 0 && armed !== null && armed <= Date.now()) await runDurableObjectAlarm(workspaceStub());
    await vi.waitFor(() => expect(queueSends).toHaveLength(1));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('entering a held state leaves the alarm alone; classification uses the object clock for due times', async () => {
    const callerNow = Date.now() + 7 * 24 * 3_600_000;
    const claimed = await withSql((sql) => seedRun(sql, 32, 'claimed'));
    const alarm = Date.now() + 3_600_000;
    await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.setAlarm(alarm));
    expect(await transition('open', 'draining')).toMatchObject({ status: 'transitioned' });
    const version = (await meta()).maintenance_version;
    const before = Date.now();
    expect(await workspaceStub().transitionMaintenance({ expectedState: 'draining', expectedVersion: version, nextState: 'frozen', classifyInFlight: true, now: callerNow }))
      .toMatchObject({ status: 'transitioned', state: 'frozen' });
    expect((await runRow(claimed)).next_due_at!).toBeLessThanOrEqual(Date.now());
    expect((await runRow(claimed)).next_due_at!).toBeGreaterThanOrEqual(before);
    await workspaceStub().transitionMaintenance({ expectedState: 'frozen', expectedVersion: version + 1, nextState: 'recovery', now: callerNow });
    expect(await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm())).toBe(alarm);
    expect(queueSends).toEqual([]);
  });
});

describe('recovery-epoch activation', () => {
  async function restoredWorkspace(): Promise<void> {
    await withSql((sql) => {
      seedRun(sql, 40, 'pending', { epoch: OLD_EPOCH, nextDueAt: NOW - 1_000 });
      seedRun(sql, 41, 'claimed', { epoch: OLD_EPOCH });
      seedRun(sql, 42, 'started', { epoch: OLD_EPOCH });
      seedRun(sql, 43, 'complete', { epoch: OLD_EPOCH });
      sql.exec(`UPDATE workspace_meta SET activated_epoch = ?, maintenance_state = 'open', maintenance_version = 3`, OLD_EPOCH);
    });
  }

  it('a restored alarm and open state stay inert under the epoch mismatch', async () => {
    await restoredWorkspace();
    const pending = runId(40);
    const before = await runRow(pending);
    await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    expect(await runDurableObjectAlarm(workspaceStub())).toBe(true);
    expect(await runRow(pending)).toEqual(before);
    expect(queueSends).toEqual([]);
    expect(await runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm())).toBeNull();
    expect(await workspaceStub().claimRun({ ...envelope(40, OLD_EPOCH), claimNonce: 'claim-nonce-0123456789', now: Date.now() }))
      .toMatchObject({ status: 'stale' });
    expect(await workspaceStub().setCollecting({ actor: OWNER_ACTOR, studyId: 'study-ops', collecting: 'paused', now: Date.now() }))
      .toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
    expect(await workspaceStub().operatorStatus()).toMatchObject({ status: 'ok', epoch: { activated: OLD_EPOCH, configuredMatches: false } });
    expect(await transition('open', 'draining')).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned', state: 'recovery' });
    expect(await transition('recovery', 'open')).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
  });

  it('activation reconciles every nonterminal generation to recovery-required, then old envelopes, claims and results are rejected', async () => {
    await restoredWorkspace();
    const stub = workspaceStub();
    const now = Date.now();
    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now })).toEqual({ status: 'not-recovery' });
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const before = await meta();
    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, now })).toEqual({ status: 'conflict' });
    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now })).toEqual({ status: 'activated', reconciledJobs: 3 });
    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now })).toEqual({ status: 'already-active' });

    const after = await meta();
    expect(after).toMatchObject({ activated_epoch: testEnv.ANALYSIS_RECOVERY_EPOCH, maintenance_state: 'recovery', maintenance_version: before.maintenance_version });
    expect(after.mutation_seq).toBeGreaterThan(before.mutation_seq);
    for (const n of [40, 41, 42]) {
      expect(await runRow(runId(n))).toMatchObject({ state: 'recovery-required', claim_nonce: null, next_due_at: null, failure_kind: 'timeout', dispatch_state: 'none' });
    }
    expect((await runRow(runId(43))).state).toBe('complete');
    expect(await stub.listReadings({ actor: OWNER_ACTOR, interviewId: 'iv-40' })).toMatchObject({
      status: 'readings',
      readings: [{ runId: runId(40), state: 'recovery-required' }],
    });
    expect((await auditRows()).at(-1)).toEqual({
      action: 'epoch.activate',
      detail: { from: OLD_EPOCH, to: testEnv.ANALYSIS_RECOVERY_EPOCH, reconciledJobs: 3 },
    });

    expect(await transition('recovery', 'open')).toMatchObject({ status: 'transitioned', state: 'open' });
    await runDurableObjectAlarm(stub);
    expect(queueSends).toEqual([]);

    const t = Date.now();
    for (const epoch of [OLD_EPOCH, testEnv.ANALYSIS_RECOVERY_EPOCH]) {
      expect(await stub.claimRun({ ...envelope(40, epoch), claimNonce: 'claim-nonce-0123456789', now: t })).not.toMatchObject({ status: 'claimed' });
    }
    expect(await stub.startRun({ ...envelope(42, OLD_EPOCH), claimNonce: 'nonce-42-abcdefghijklmnop', requiredRemainingMs: 1_000, now: t }))
      .toMatchObject({ status: 'stale' });
    expect(await stub.settleRun({ ...envelope(41, OLD_EPOCH), claimNonce: 'nonce-41-abcdefghijklmnop', now: t, outcome: { kind: 'uncertain' } }))
      .toMatchObject({ status: 'stale' });
    expect(await stub.startRun({ ...envelope(42, testEnv.ANALYSIS_RECOVERY_EPOCH), claimNonce: 'nonce-42-abcdefghijklmnop', requiredRemainingMs: 1_000, now: t }))
      .toEqual({ status: 'stale' });
    expect(await stub.settleRun({ ...envelope(41, testEnv.ANALYSIS_RECOVERY_EPOCH), claimNonce: 'nonce-41-abcdefghijklmnop', now: t, outcome: { kind: 'uncertain' } }))
      .toEqual({ status: 'stale' });
    expect(await runRow(runId(41))).toMatchObject({ state: 'recovery-required' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('activation never re-adopts an epoch this object already superseded, and always advances the watermark', async () => {
    const stub = workspaceStub();
    const configured = testEnv.ANALYSIS_RECOVERY_EPOCH;
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET activated_epoch = ?, maintenance_state = 'recovery'`, OLD_EPOCH));
    const before = await meta();
    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toEqual({ status: 'activated', reconciledJobs: 0 });
    expect((await meta()).mutation_seq).toBeGreaterThan(before.mutation_seq);

    const outcome = await runInDurableObject(workspaceStub(), async (instance) => {
      const env = (instance as unknown as { env: WorkspaceEnv }).env;
      env.ANALYSIS_RECOVERY_EPOCH = OLD_EPOCH;
      try {
        return await (instance as unknown as { activateRecoveryEpoch: (input: unknown) => Promise<unknown> })
          .activateRecoveryEpoch({ expectedActivatedEpoch: configured, now: Date.now() });
      } finally {
        env.ANALYSIS_RECOVERY_EPOCH = configured;
      }
    });
    expect(outcome).toEqual({ status: 'conflict' });
    expect((await meta()).activated_epoch).toBe(configured);
    expect((await auditRows()).filter((row) => row.action === 'epoch.activate').map((row) => [row.detail.from, row.detail.to]))
      .toEqual([[OLD_EPOCH, configured]]);
  });

  it('activation refuses an unset configured epoch and never adopts one from the request', async () => {
    await restoredWorkspace();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const outcome = await runInDurableObject(workspaceStub(), async (instance) => {
      const env = (instance as unknown as { env: WorkspaceEnv }).env;
      const configured = env.ANALYSIS_RECOVERY_EPOCH;
      env.ANALYSIS_RECOVERY_EPOCH = 'not-an-epoch';
      try {
        return await (instance as unknown as { activateRecoveryEpoch: (input: unknown) => Promise<unknown> })
          .activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() });
      } finally {
        env.ANALYSIS_RECOVERY_EPOCH = configured;
      }
    });
    expect(outcome).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
    expect((await meta()).activated_epoch).toBe(OLD_EPOCH);
  });
});

describe('point-in-time restore entry point', () => {
  const BOOKMARK = '0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b';
  const UNDO = '0000007c-0000b26f-00001539-1c3e87bb37b3db5cc52eedb93cd3b96c';
  const DAY_MS = 24 * 3_600_000;

  async function rotatedAndFrozen(state: MaintenanceState = 'frozen', version = 5): Promise<void> {
    await withSql((sql) => {
      sql.exec(`UPDATE workspace_meta SET maintenance_state = ?, maintenance_version = ?, activated_epoch = ?`, state, version, OLD_EPOCH);
    });
  }

  function request(overrides: Partial<RestoreBookmarkInput> = {}): RestoreBookmarkInput {
    return { expectedState: 'frozen', expectedVersion: 5, bookmark: BOOKMARK, at: null, now: Date.now(), ...overrides };
  }

  type Stubbed = { outcome: RestoreBookmarkOutcome; events: string[]; abortReasons: unknown[] };

  async function restoreWithStubbedStorage(input: RestoreBookmarkInput, env: Partial<WorkspaceEnv> = {}): Promise<Stubbed> {
    return runInDurableObject(workspaceStub(), async (instance, state) => {
      const events: string[] = [];
      const lookup = vi.spyOn(state.storage, 'getBookmarkForTime').mockImplementation(async (time) => {
        events.push(`lookup:${Number(time)}`);
        return BOOKMARK;
      });
      const schedule = vi.spyOn(state.storage, 'onNextSessionRestoreBookmark').mockImplementation(async (bookmark) => {
        events.push(`schedule:${bookmark}`);
        return UNDO;
      });
      const abort = vi.spyOn(state, 'abort').mockImplementation(() => {
        events.push('abort');
      });
      const instanceEnv = (instance as unknown as { env: WorkspaceEnv }).env;
      const saved = Object.fromEntries(Object.keys(env).map((name) => [name, instanceEnv[name]]));
      Object.assign(instanceEnv, env);
      try {
        const outcome = await (instance as unknown as { restoreToBookmark(input: RestoreBookmarkInput): Promise<RestoreBookmarkOutcome> })
          .restoreToBookmark(input);
        events.push(`reply:${outcome.status}`);
        if (outcome.status === 'scheduled') await vi.waitFor(() => expect(abort).toHaveBeenCalled());
        else await new Promise((resolve) => setTimeout(resolve, 20));
        return { outcome, events, abortReasons: abort.mock.calls.map((call) => call[0]) };
      } finally {
        Object.assign(instanceEnv, saved);
        lookup.mockRestore();
        schedule.mockRestore();
        abort.mockRestore();
      }
    });
  }

  it('refuses before any point-in-time storage call unless held at the expected version with the epoch already rotated', async () => {
    const configured = testEnv.ANALYSIS_RECOVERY_EPOCH;
    const cases: Array<[string, () => Promise<void>, RestoreBookmarkInput, Partial<WorkspaceEnv>, RestoreBookmarkOutcome]> = [
      ['an open workspace', () => withSql((sql) => {
        sql.exec(`UPDATE workspace_meta SET activated_epoch = ?, maintenance_version = 5`, OLD_EPOCH);
      }),
        request({ expectedState: 'open' }), {}, { status: 'not-held', state: 'open', version: 5 }],
      ['a draining workspace', () => rotatedAndFrozen('draining'),
        request({ expectedState: 'draining' }), {}, { status: 'not-held', state: 'draining', version: 5 }],
      ['a stale version', () => rotatedAndFrozen('frozen', 6), request(), {}, { status: 'conflict', state: 'frozen', version: 6 }],
      ['a stale state', () => rotatedAndFrozen('recovery', 5), request(), {}, { status: 'conflict', state: 'recovery', version: 5 }],
      ['an epoch that was never rotated', () => withSql((sql) => {
        sql.exec(`UPDATE workspace_meta SET maintenance_state = 'frozen', maintenance_version = 5`);
      }),
        request(), {}, { status: 'epoch-not-rotated' }],
      ['an unset configured epoch', () => rotatedAndFrozen(), request(), { ANALYSIS_RECOVERY_EPOCH: 'not-an-epoch' }, { status: 'epoch-not-rotated' }],
      ['a configured epoch this object already replaced', async () => {
        await rotatedAndFrozen();
        await withSql((sql) => sql.exec(
          `INSERT INTO operator_audit (at, action, detail_json) VALUES (?, 'epoch.activate', ?)`,
          NOW, JSON.stringify({ from: configured, to: OLD_EPOCH, reconciledJobs: 0 }),
        ));
      }, request(), {}, { status: 'epoch-not-rotated' }],
      ['another workspace identity', () => rotatedAndFrozen(), request(), { WORKSPACE_ID: `ws_${'9'.repeat(32)}` },
        { status: 'held', reason: 'workspace-identity-mismatch' }],
      ['both a bookmark and a time', () => rotatedAndFrozen(), request({ at: Date.now() - 60_000 }), {}, { status: 'invalid-request' }],
      ['neither a bookmark nor a time', () => rotatedAndFrozen(), request({ bookmark: null }), {}, { status: 'invalid-request' }],
      ['a malformed bookmark', () => rotatedAndFrozen(), request({ bookmark: 'not a bookmark; drop' }), {}, { status: 'invalid-request' }],
      ['a time ahead of the object clock', () => rotatedAndFrozen(), request({ bookmark: null, at: Date.now() + 60_000 }), {}, { status: 'invalid-request' }],
      ['a time beyond the 30-day window', () => rotatedAndFrozen(), request({ bookmark: null, at: Date.now() - 31 * DAY_MS }), {}, { status: 'invalid-request' }],
      ['an unknown expected state', () => rotatedAndFrozen(), request({ expectedState: 'paused' as MaintenanceState }), {}, { status: 'invalid-request' }],
      ['a negative expected version', () => rotatedAndFrozen(), request({ expectedVersion: -1 }), {}, { status: 'invalid-request' }],
    ];
    for (const [label, arrange, input, env, expected] of cases) {
      await reset();
      await arrange();
      const before = await meta();
      const audit = await auditRows();
      const result = await restoreWithStubbedStorage(input, env);
      expect(result.outcome, label).toEqual(expected);
      expect(result.events, label).toEqual([`reply:${expected.status}`]);
      expect(await meta(), label).toEqual(before);
      expect(await auditRows(), label).toEqual(audit);
    }
  });

  it('a time resolves to a bookmark, the restore is scheduled for the next session, the reply goes out, then the object restarts', async () => {
    await rotatedAndFrozen();
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    const before = await meta();
    const at = Date.now() - 2 * DAY_MS;
    const result = await restoreWithStubbedStorage(request({ bookmark: null, at }));
    expect(result.outcome).toEqual({ status: 'scheduled', bookmark: BOOKMARK, undoBookmark: UNDO });
    expect(result.events).toEqual([`lookup:${at}`, `schedule:${BOOKMARK}`, 'reply:scheduled', 'abort']);
    expect(result.abortReasons).toEqual(['point-in-time restore scheduled']);
    expect(await meta()).toEqual(before);
    expect(await auditRows()).toEqual([]);
    const events = logged.map((line) => JSON.parse(line) as Record<string, unknown>).filter((event) => event.event === 'operator.action');
    expect(events).toEqual([expect.objectContaining({ operation: 'restore.schedule' })]);
    expect(events[0]).not.toHaveProperty('reason');
    expect(logged.join('\n')).not.toContain(BOOKMARK.slice(0, 17));
  });

  it('a bookmark is scheduled as given, from recovery as well as frozen; a platform refusal schedules nothing and never restarts', async () => {
    await rotatedAndFrozen('recovery', 8);
    const direct = await restoreWithStubbedStorage(request({ expectedState: 'recovery', expectedVersion: 8 }));
    expect(direct.outcome).toEqual({ status: 'scheduled', bookmark: BOOKMARK, undoBookmark: UNDO });
    expect(direct.events).toEqual([`schedule:${BOOKMARK}`, 'reply:scheduled', 'abort']);

    const refused = await runInDurableObject(workspaceStub(), async (instance, state) => {
      vi.spyOn(state.storage, 'getBookmarkForTime').mockRejectedValue(new Error('outside the retention window'));
      const schedule = vi.spyOn(state.storage, 'onNextSessionRestoreBookmark');
      const abort = vi.spyOn(state, 'abort').mockImplementation(() => undefined);
      const outcome = await (instance as unknown as { restoreToBookmark(input: RestoreBookmarkInput): Promise<RestoreBookmarkOutcome> })
        .restoreToBookmark(request({ expectedState: 'recovery', expectedVersion: 8, bookmark: null, at: Date.now() - DAY_MS }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { outcome, scheduled: schedule.mock.calls.length, aborted: abort.mock.calls.length };
    });
    expect(refused).toEqual({ outcome: { status: 'bookmark-refused' }, scheduled: 0, aborted: 0 });
  });

  it('through the RPC stub the scheduled reply reaches the caller, then the object really resets and reopens', async () => {
    await rotatedAndFrozen();
    await runInDurableObject(workspaceStub(), async (instance, state) => {
      (instance as unknown as { restoreProbe?: string }).restoreProbe = 'before-restart';
      vi.spyOn(state.storage, 'onNextSessionRestoreBookmark').mockResolvedValue(UNDO);
    });
    expect(await workspaceStub().restoreToBookmark(request())).toEqual({ status: 'scheduled', bookmark: BOOKMARK, undoBookmark: UNDO });
    await vi.waitFor(async () => {
      const probe = await runInDurableObject(workspaceStub(), (instance) => (instance as unknown as { restoreProbe?: string }).restoreProbe ?? 'fresh');
      expect(probe).toBe('fresh');
    });
    expect(await workspaceStub().operatorStatus()).toMatchObject({
      status: 'ok',
      maintenance: { state: 'frozen', version: 5 },
      epoch: { activated: OLD_EPOCH, configuredMatches: false },
    });
  });

  it('the local runtime has no point-in-time recovery: through the RPC stub its storage refuses and nothing is scheduled', async () => {
    await rotatedAndFrozen();
    const stub = workspaceStub();
    expect(await stub.restoreToBookmark(request({ bookmark: null, at: Date.now() - 60_000 }))).toEqual({ status: 'bookmark-refused' });
    expect(await stub.restoreToBookmark(request())).toEqual({ status: 'bookmark-refused' });
    expect(await meta()).toMatchObject({ maintenance_state: 'frozen', maintenance_version: 5, activated_epoch: OLD_EPOCH });
    expect(await stub.operatorStatus()).toMatchObject({ status: 'ok', epoch: { activated: OLD_EPOCH, configuredMatches: false } });
  });
});
