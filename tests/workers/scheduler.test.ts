// The single alarm in the real WorkspaceStore (workerd SQLite + alarms):
// outbox dispatch, lease watchdog, dispatch budget, quarantine and bounded
// cleanup. The Queue producer is intercepted; no provider request can happen here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import {
  ANALYSIS_ALARM_BATCH,
  ANALYSIS_ALARM_FAILURE_RETRY_MS,
  ANALYSIS_ATTACH_MARGIN_MS,
  ANALYSIS_MAX_DISPATCH_ATTEMPTS,
  ANALYSIS_MAX_PRESTART_AGE_MS,
  ANALYSIS_TERMINAL_JOB_RETENTION_MS,
  ANALYSIS_WATCHDOG_AFTER_SEND_MS,
  QUEUED_SYNTHESIS_DEADLINE_MS,
  dispatchBackoffMs,
} from '../../src/lib/storage/analysisProtocol';
import {
  runAlarm,
  quarantineBackoffMs,
  CLEANUP_BATCH,
  CLEANUP_INTERVAL_MS,
  LINK_CLEANUP_GRACE_MS,
  QUARANTINE_MAX_MS,
} from '../../cloudflare/workspace/scheduler';
import { claimRun } from '../../cloudflare/workspace/analysis';
import { testEnv, workspaceStub } from './helpers';
import {
  captureQueue,
  currentAlarm,
  deleteInterviewLikeStudyDeletion,
  fenceOf,
  HOUR_MS,
  installProviderFixture,
  jobRow,
  mutationSeq,
  OWNER_ACTOR,
  resetWorkspace,
  seedJob,
  SEND_RESPONSE,
  sqlRows,
  sqlRun,
  TRANSCRIPT_MARKER,
  workspaceContext,
  type QueueCapture,
} from './jobFixtures';

const OTHER_EPOCH = 'ep_ffffffffffffffffffffffffffffffff';
const OTHER_WORKSPACE_ID = 'ws_ffffffffffffffffffffffffffffffff';
const REQUIRED_REMAINING = QUEUED_SYNTHESIS_DEADLINE_MS + ANALYSIS_ATTACH_MARGIN_MS;

let queue: QueueCapture;

beforeEach(async () => {
  await resetWorkspace();
  queue = captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function makeDue(runId: string): Promise<void> {
  await sqlRun(`UPDATE analysis_runs SET next_due_at = ? WHERE id = ?`, Date.now() - 1, runId);
}

/** Run the object's alarm now; seeds an alarm first if none is scheduled. */
async function fireAlarm(): Promise<void> {
  const stub = workspaceStub();
  if ((await currentAlarm()) === null) {
    await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now() + HOUR_MS));
  }
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}

describe('dispatch', () => {
  it('sends one identifier-only envelope after committing its reservation, then records the send', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const before = Date.now();
    await fireAlarm();
    expect(queue.messages).toEqual([job.message]);
    expect(Object.keys(queue.messages[0] as object).sort()).toEqual(
      ['recoveryEpoch', 'runId', 'v', 'workspaceId'],
    );
    expect(JSON.stringify(queue.messages)).not.toContain(TRANSCRIPT_MARKER);
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'pending', dispatch_state: 'sent', dispatch_attempts: 1 });
    expect(row.next_due_at as number).toBeGreaterThanOrEqual(before + ANALYSIS_WATCHDOG_AFTER_SEND_MS);
    const alarm = await currentAlarm();
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeLessThanOrEqual(row.next_due_at as number);
    expect(provider.requests).toHaveLength(0);
  });

  it('keeps the reservation and its backoff durable when the send acknowledgement is lost', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    queue.fail = true;
    const first = Date.now();
    await fireAlarm();
    let row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'pending', dispatch_state: 'reserved', dispatch_attempts: 1 });
    expect(row.next_due_at as number).toBeGreaterThanOrEqual(first + dispatchBackoffMs(1));
    expect(row.next_due_at as number).toBeLessThan(first + dispatchBackoffMs(2) + 1_000);
    expect((await currentAlarm()) as number).toBeLessThanOrEqual(row.next_due_at as number);

    await makeDue(job.runId);
    const second = Date.now();
    await fireAlarm();
    row = await jobRow(job.runId);
    expect(row).toMatchObject({ dispatch_state: 'reserved', dispatch_attempts: 2 });
    expect(row.next_due_at as number).toBeGreaterThanOrEqual(second + dispatchBackoffMs(2));

    queue.fail = false;
    await makeDue(job.runId);
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 3 });
    expect(queue.messages).toEqual([job.message]);
    expect(provider.requests).toHaveLength(0);
  });

  it('never acknowledges a send over a claim that raced it', async () => {
    const job = await seedJob();
    const nonce = crypto.randomUUID();
    const state = await runInDurableObject(workspaceStub(), (_instance, objectState) => objectState);
    vi.mocked(testEnv.ANALYSIS_QUEUE.send).mockImplementation(async (body: unknown) => {
      queue.messages.push(body);
      const claimed = await claimRun(workspaceContext(state), { ...fenceOf(job), claimNonce: nonce, now: Date.now() });
      expect(claimed.status).toBe('claimed');
      return SEND_RESPONSE;
    });
    await fireAlarm();
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'claimed', claim_nonce: nonce, dispatch_attempts: 1 });
    expect(row.next_due_at).toBe(row.claim_expires_at);
  });

  it('re-arms no later than the watchdog check in the same unit that records the send', async () => {
    const job = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET dispatch_attempts = 6, dispatch_state = 'reserved', next_due_at = ? WHERE id = ?`,
      Date.now() - 1, job.runId);
    expect(dispatchBackoffMs(7)).toBeGreaterThan(ANALYSIS_WATCHDOG_AFTER_SEND_MS);
    const commits: Array<{ alarm: number | null; due: number | null; dispatchState: string }> = [];
    await runInDurableObject(workspaceStub(), (_instance, state) => {
      const storage = state.storage;
      const original = storage.transaction.bind(storage) as (closure: () => Promise<unknown>) => Promise<unknown>;
      vi.spyOn(storage, 'transaction').mockImplementation((async (closure: () => Promise<unknown>) => {
        const result = await original(closure);
        const row = storage.sql
          .exec<{ next_due_at: number | null; dispatch_state: string }>(`SELECT next_due_at, dispatch_state FROM analysis_runs WHERE id = ?`, job.runId)
          .one();
        commits.push({ alarm: await storage.getAlarm(), due: row.next_due_at, dispatchState: row.dispatch_state });
        return result;
      }) as typeof storage.transaction);
    });
    await fireAlarm();
    const recorded = commits.find((commit) => commit.dispatchState === 'sent');
    expect(recorded).toBeDefined();
    expect(recorded?.alarm).not.toBeNull();
    expect(recorded?.alarm as number).toBeLessThanOrEqual(recorded?.due as number);
    expect(await jobRow(job.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 7 });
  });

  it('processes at most 25 due rows per alarm and re-arms immediately for the rest', async () => {
    for (let index = 0; index < ANALYSIS_ALARM_BATCH + 2; index += 1) await seedJob();
    await sqlRun(`UPDATE analysis_runs SET next_due_at = ?`, Date.now() - 1);
    const sent = await runInDurableObject(workspaceStub(), async (_instance, state) => {
      await runAlarm(workspaceContext(state), undefined);
      return {
        messages: queue.messages.length,
        unsent: state.storage.sql.exec(`SELECT id FROM analysis_runs WHERE dispatch_state = 'unsent'`).toArray().length,
      };
    });
    expect(sent).toEqual({ messages: ANALYSIS_ALARM_BATCH, unsent: 2 });
    await vi.waitFor(() => expect(queue.messages).toHaveLength(ANALYSIS_ALARM_BATCH + 2), { timeout: dispatchBackoffMs(1) - 2_000, interval: 25 });
    expect(new Set(queue.messages.map((message) => (message as { runId: string }).runId)).size).toBe(ANALYSIS_ALARM_BATCH + 2);
  });
});

describe('dispatch budget', () => {
  it('records failed/provider and stops after 16 dispatch attempts', async () => {
    const job = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET dispatch_attempts = ?, dispatch_state = 'sent', next_due_at = ? WHERE id = ?`,
      ANALYSIS_MAX_DISPATCH_ATTEMPTS, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', next_due_at: null });
    expect(await workspaceStub().listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId })).toMatchObject({
      status: 'readings',
      readings: [{ runId: job.runId, generation: 1, state: 'failed' }],
    });
  });

  it('records failed/provider 24 hours after allocation even with budget left', async () => {
    const job = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET allocated_at = ?, next_due_at = ? WHERE id = ?`,
      Date.now() - ANALYSIS_MAX_PRESTART_AGE_MS, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider' });
  });

  it('re-sends an acknowledged but unclaimed delivery for one budget unit when no consumer contact followed it', async () => {
    const job = await seedJob();
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 1 });
    await makeDue(job.runId);
    await fireAlarm();
    expect(queue.messages).toEqual([job.message, job.message]);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', dispatch_state: 'sent', dispatch_attempts: 2 });
  });

  async function consumerWorksOn(other: Awaited<ReturnType<typeof seedJob>>): Promise<void> {
    const outcome = await workspaceStub().claimRun({ ...fenceOf(other), claimNonce: crypto.randomUUID(), now: Date.now() });
    expect(outcome.status).toBe('claimed');
  }

  it('defers an acknowledged delivery behind a live consumer backlog without charging or re-sending', async () => {
    const job = await seedJob();
    const other = await seedJob();
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 1 });
    const sends = () => queue.messages.filter((message) => (message as { runId: string }).runId === job.runId).length;
    expect(sends()).toBe(1);
    await sqlRun(`UPDATE analysis_runs SET updated_at = ? WHERE id = ?`, Date.now() - 60_000, job.runId);
    await consumerWorksOn(other);
    await makeDue(job.runId);
    const before = Date.now();
    await fireAlarm();
    const deferred = await jobRow(job.runId);
    expect(deferred).toMatchObject({ state: 'pending', dispatch_state: 'sent', dispatch_attempts: 1 });
    expect(deferred.next_due_at as number).toBeGreaterThanOrEqual(before + ANALYSIS_WATCHDOG_AFTER_SEND_MS);
    expect((await currentAlarm()) as number).toBeLessThanOrEqual(deferred.next_due_at as number);
    expect(sends()).toBe(1);

    await makeDue(job.runId);
    await fireAlarm();
    expect(sends()).toBe(2);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', dispatch_state: 'sent', dispatch_attempts: 2 });
  });

  it('applies budget exhaustion only when a unit must be charged', async () => {
    const job = await seedJob();
    const other = await seedJob();
    await consumerWorksOn(other);
    await sqlRun(`UPDATE analysis_runs SET dispatch_attempts = ?, dispatch_state = 'sent', updated_at = ?, next_due_at = ? WHERE id = ?`,
      ANALYSIS_MAX_DISPATCH_ATTEMPTS, Date.now() - 60_000, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', dispatch_state: 'sent', dispatch_attempts: ANALYSIS_MAX_DISPATCH_ATTEMPTS });
    expect(queue.messages).toHaveLength(0);
    await makeDue(job.runId);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', next_due_at: null });
  });

  it('keeps the 24-hour pre-start cap while the consumer is live', async () => {
    const job = await seedJob();
    const other = await seedJob();
    await consumerWorksOn(other);
    await sqlRun(`UPDATE analysis_runs SET dispatch_attempts = 1, dispatch_state = 'sent', allocated_at = ?, updated_at = ?, next_due_at = ? WHERE id = ?`,
      Date.now() - ANALYSIS_MAX_PRESTART_AGE_MS, Date.now() - 60_000, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', next_due_at: null });
  });
});

describe('lease watchdog', () => {
  it('returns an expired unstarted claim to pending with a fresh dispatch and fences the old nonce', async () => {
    const job = await seedJob();
    const stub = workspaceStub();
    const nonce = crypto.randomUUID();
    await stub.claimRun({ ...fenceOf(job), claimNonce: nonce, now: Date.now() });
    await evictDurableObject(stub);
    await sqlRun(`UPDATE analysis_runs SET claim_expires_at = ?, next_due_at = ? WHERE id = ?`, Date.now() - 1, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', claim_nonce: null, dispatch_state: 'sent', dispatch_attempts: 1 });
    expect(queue.messages).toEqual([job.message]);
    expect(await stub.startRun({ ...fenceOf(job), claimNonce: nonce, requiredRemainingMs: REQUIRED_REMAINING, now: Date.now() }))
      .toEqual({ status: 'stale' });
  });

  it('marks a started run whose process died recovery-required after the lease, never pending', async () => {
    const job = await seedJob();
    const stub = workspaceStub();
    const nonce = crypto.randomUUID();
    await stub.claimRun({ ...fenceOf(job), claimNonce: nonce, now: Date.now() });
    await stub.startRun({ ...fenceOf(job), claimNonce: nonce, requiredRemainingMs: REQUIRED_REMAINING, now: Date.now() });
    await evictDurableObject(stub);
    await sqlRun(`UPDATE analysis_runs SET claim_expires_at = ?, next_due_at = ? WHERE id = ?`, Date.now() - 1, Date.now() - 1, job.runId);
    expect(await currentAlarm()).not.toBeNull();
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'recovery-required', failure_kind: 'timeout', next_due_at: null });
    expect(await stub.listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId })).toMatchObject({
      status: 'readings',
      readings: [{ runId: job.runId, state: 'recovery-required' }],
    });
    expect(await stub.claimRun({ ...fenceOf(job), claimNonce: crypto.randomUUID(), now: Date.now() })).toEqual({ status: 'terminal' });
  });

  it('keeps an unexpired lease covered by the alarm instead of redispatching it', async () => {
    const job = await seedJob();
    const stub = workspaceStub();
    await stub.claimRun({ ...fenceOf(job), claimNonce: crypto.randomUUID(), now: Date.now() });
    const leased = await jobRow(job.runId);
    await sqlRun(`UPDATE analysis_runs SET next_due_at = ? WHERE id = ?`, Date.now() - 1, job.runId);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'claimed', next_due_at: leased.claim_expires_at });
    expect((await currentAlarm()) as number).toBeLessThanOrEqual(leased.claim_expires_at as number);
  });
});

describe('restore, maintenance and deletion fences', () => {
  it('leaves a restored alarm inert under an epoch mismatch and does not re-arm', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    await sqlRun(`UPDATE workspace_meta SET activated_epoch = ?`, OTHER_EPOCH);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', dispatch_state: 'unsent', dispatch_attempts: 0 });
    expect(await currentAlarm()).toBeNull();
  });

  it('keeps an hourly wake-up under a workspace identity mismatch, with no send and no write', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    const stub = workspaceStub();
    const rowBefore = await jobRow(job.runId);
    const metaBefore = await sqlRows(`SELECT * FROM workspace_meta`);
    let originalEnv: unknown;
    await runInDurableObject(stub, (instance) => {
      const target = instance as unknown as { env: Record<string, unknown> };
      originalEnv = target.env;
      target.env = { ...target.env, WORKSPACE_ID: OTHER_WORKSPACE_ID };
    });
    const firedAt = Date.now();
    try {
      await fireAlarm();
    } finally {
      await runInDurableObject(stub, (instance) => {
        (instance as unknown as { env: unknown }).env = originalEnv;
      });
    }
    const alarm = await currentAlarm();
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeGreaterThanOrEqual(firedAt + HOUR_MS);
    expect(alarm as number).toBeLessThan(firedAt + HOUR_MS + 60_000);
    expect(queue.messages).toHaveLength(0);
    expect(testEnv.ANALYSIS_QUEUE.send).not.toHaveBeenCalled();
    expect(await jobRow(job.runId)).toEqual(rowBefore);
    expect(await sqlRows(`SELECT * FROM workspace_meta`)).toEqual(metaBefore);
  });

  it('restores a wake-up lost under an epoch mismatch once the configuration is corrected', async () => {
    const job = await seedJob();
    const stub = workspaceStub();
    const nonce = crypto.randomUUID();
    await stub.claimRun({ ...fenceOf(job), claimNonce: nonce, now: Date.now() });
    await stub.startRun({ ...fenceOf(job), claimNonce: nonce, requiredRemainingMs: REQUIRED_REMAINING, now: Date.now() });
    await sqlRun(`UPDATE analysis_runs SET claim_expires_at = ?, next_due_at = ? WHERE id = ?`, Date.now() - 1, Date.now() - 1, job.runId);
    await sqlRun(`UPDATE workspace_meta SET activated_epoch = ?`, OTHER_EPOCH);
    await fireAlarm();
    expect(await currentAlarm()).toBeNull();
    expect(await jobRow(job.runId)).toMatchObject({ state: 'started' });

    await sqlRun(`UPDATE workspace_meta SET activated_epoch = ?`, testEnv.ANALYSIS_RECOVERY_EPOCH);
    expect(await stub.requestReading({
      actor: OWNER_ACTOR,
      interviewId: job.interviewId,
      expectedGeneration: 1,
      idempotencyKey: 'restore-wakeup-key-01',
      budget: { counters: [{ key: 'a'.repeat(64), maximum: 10, windowSeconds: 3_600 }] },
      now: Date.now(),
    })).toEqual({ status: 'existing', runId: job.runId, generation: 1 });
    await vi.waitFor(async () => expect((await jobRow(job.runId)).state).toBe('recovery-required'), { timeout: 5_000, interval: 25 });
  });

  it('stops dispatch and cleanup when a freeze commits while a Queue send is in flight', async () => {
    const first = await seedJob();
    const second = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET next_due_at = ? WHERE id = ?`, Date.now() - 2, first.runId);
    await makeDue(second.runId);
    await sqlRun(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, disposition, created_at, expires_at)
       VALUES ('reading-request', 'r-expired', '1', 'accepted', ?, ?)`,
      Date.now() - 2_000,
      Date.now() - 1_000,
    );
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'draining'`);
    const [{ maintenance_version: version }] = await sqlRows<{ maintenance_version: number }>(`SELECT maintenance_version FROM workspace_meta`);
    const secondBefore = await jobRow(second.runId);
    const seqBefore = await mutationSeq();
    const transitions: unknown[] = [];
    vi.mocked(testEnv.ANALYSIS_QUEUE.send).mockImplementation(async (body: unknown) => {
      queue.messages.push(structuredClone(body));
      if (transitions.length === 0) {
        transitions.push(await workspaceStub().transitionMaintenance({
          expectedState: 'draining', expectedVersion: version, nextState: 'frozen', now: Date.now(),
        }));
      }
      return SEND_RESPONSE;
    });
    await fireAlarm();
    expect(transitions).toEqual([{ status: 'transitioned', state: 'frozen', version: version + 1 }]);
    expect(queue.messages).toEqual([first.message]);
    expect(await jobRow(first.runId)).toMatchObject({ state: 'pending', dispatch_state: 'reserved', dispatch_attempts: 1 });
    expect(await jobRow(second.runId)).toEqual(secondBefore);
    expect(await sqlRows(`SELECT key_digest FROM idempotency_receipts WHERE key_digest = 'r-expired'`)).toHaveLength(1);
    expect(await mutationSeq()).toBe(seqBefore);

    expect(await workspaceStub().transitionMaintenance({ expectedState: 'frozen', expectedVersion: version + 1, nextState: 'open', now: Date.now() }))
      .toMatchObject({ status: 'transitioned', state: 'open' });
    await makeDue(first.runId);
    await fireAlarm();
    expect(await jobRow(first.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 2 });
    expect(await jobRow(second.runId)).toMatchObject({ dispatch_state: 'sent', dispatch_attempts: 1 });
    expect(await sqlRows(`SELECT key_digest FROM idempotency_receipts WHERE key_digest = 'r-expired'`)).toHaveLength(0);
  });

  it('stops the remaining rows and cleanup when a freeze commits during a send that then fails', async () => {
    const first = await seedJob();
    const second = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET next_due_at = ? WHERE id = ?`, Date.now() - 2, first.runId);
    await makeDue(second.runId);
    await sqlRun(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, disposition, created_at, expires_at)
       VALUES ('reading-request', 'r-expired', '1', 'accepted', ?, ?)`,
      Date.now() - 2_000,
      Date.now() - 1_000,
    );
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'draining'`);
    const [{ maintenance_version: version }] = await sqlRows<{ maintenance_version: number }>(`SELECT maintenance_version FROM workspace_meta`);
    const secondBefore = await jobRow(second.runId);
    vi.mocked(testEnv.ANALYSIS_QUEUE.send).mockImplementation(async () => {
      await workspaceStub().transitionMaintenance({ expectedState: 'draining', expectedVersion: version, nextState: 'frozen', now: Date.now() });
      throw new Error('synthetic queue send failure');
    });
    await fireAlarm();
    expect(vi.mocked(testEnv.ANALYSIS_QUEUE.send)).toHaveBeenCalledTimes(1);
    expect(await jobRow(first.runId)).toMatchObject({ state: 'pending', dispatch_state: 'reserved', dispatch_attempts: 1 });
    expect(await jobRow(second.runId)).toEqual(secondBefore);
    expect(await sqlRows(`SELECT key_digest FROM idempotency_receipts WHERE key_digest = 'r-expired'`)).toHaveLength(1);
  });

  it('skips cleanup when a freeze commits during the last send of the batch', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    await sqlRun(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, disposition, created_at, expires_at)
       VALUES ('reading-request', 'r-expired', '1', 'accepted', ?, ?)`,
      Date.now() - 2_000,
      Date.now() - 1_000,
    );
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'draining'`);
    const [{ maintenance_version: version }] = await sqlRows<{ maintenance_version: number }>(`SELECT maintenance_version FROM workspace_meta`);
    vi.mocked(testEnv.ANALYSIS_QUEUE.send).mockImplementation(async () => {
      await workspaceStub().transitionMaintenance({ expectedState: 'draining', expectedVersion: version, nextState: 'frozen', now: Date.now() });
      throw new Error('synthetic queue send failure');
    });
    await fireAlarm();
    expect(await jobRow(job.runId)).toMatchObject({ dispatch_state: 'reserved', dispatch_attempts: 1 });
    expect(await sqlRows(`SELECT key_digest FROM idempotency_receipts WHERE key_digest = 'r-expired'`)).toHaveLength(1);
  });

  it('fences dispatch while frozen and dispatches while draining', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'frozen'`);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await currentAlarm()).toBeNull();
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'draining'`);
    await fireAlarm();
    expect(queue.messages).toEqual([job.message]);
  });

  it('removes a due run whose study is fenced instead of dispatching it', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    await sqlRun(`INSERT INTO deletion_fences (kind, target_id, deleted_at, expires_at) VALUES ('study', ?, ?, ?)`,
      job.studyId, Date.now(), Date.now() + HOUR_MS);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await sqlRows(`SELECT id FROM analysis_runs WHERE id = ?`, job.runId)).toHaveLength(0);
  });

  it('dispatches nothing for a run removed by interview deletion', async () => {
    const job = await seedJob();
    await deleteInterviewLikeStudyDeletion(job);
    await fireAlarm();
    expect(queue.messages).toHaveLength(0);
    expect(await sqlRows(`SELECT id FROM interviews WHERE id = ?`, job.interviewId)).toHaveLength(0);
  });
});

describe('alarm failure and bounded cleanup', () => {
  it('persists a retry alarm before returning when storage fails during the alarm', async () => {
    const job = await seedJob();
    await makeDue(job.runId);
    const stub = workspaceStub();
    await runInDurableObject(stub, (_instance, state) => {
      vi.spyOn(state.storage, 'transaction').mockRejectedValueOnce(new Error('synthetic storage fault'));
      vi.spyOn(state.storage, 'transactionSync').mockImplementationOnce(() => {
        throw new Error('synthetic storage fault');
      });
    });
    const before = Date.now();
    await fireAlarm();
    const alarm = await currentAlarm();
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeGreaterThanOrEqual(before + ANALYSIS_ALARM_FAILURE_RETRY_MS - 1_000);
    expect(queue.messages).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', dispatch_attempts: 0 });
    await evictDurableObject(stub);
    await fireAlarm();
    expect(queue.messages).toEqual([job.message]);
  });

  it('quarantines a row whose settlement fails, without patching it or starving the rest of the batch', async () => {
    const first = await seedJob();
    const second = await seedJob();
    await sqlRun(`UPDATE analysis_runs SET next_due_at = ? WHERE id = ?`, Date.now() - 2, first.runId);
    await makeDue(second.runId);
    const untouched = await jobRow(first.runId);
    const stub = workspaceStub();
    await runInDurableObject(stub, (_instance, state) => {
      vi.spyOn(state.storage, 'transaction').mockRejectedValueOnce(new Error('synthetic row fault'));
    });
    const before = Date.now();
    await fireAlarm();
    expect(queue.messages).toEqual([second.message]);
    expect(await jobRow(first.runId)).toEqual(untouched);
    expect((await currentAlarm()) as number).toBeLessThanOrEqual(before + ANALYSIS_ALARM_FAILURE_RETRY_MS + 1_000);
    await fireAlarm();
    expect(await jobRow(first.runId)).toEqual(untouched);
    await evictDurableObject(stub);
    await fireAlarm();
    expect(queue.messages).toEqual([second.message, first.message]);
  });

  it('doubles a repeatedly failing row\'s quarantine up to an hour', () => {
    expect([1, 2, 3, 8, 50].map(quarantineBackoffMs)).toEqual([
      ANALYSIS_ALARM_FAILURE_RETRY_MS,
      2 * ANALYSIS_ALARM_FAILURE_RETRY_MS,
      4 * ANALYSIS_ALARM_FAILURE_RETRY_MS,
      QUARANTINE_MAX_MS,
      QUARANTINE_MAX_MS,
    ]);
  });

  it('deletes only expired rows and prunes old terminal preserved 5.x detail but never the current generation', async () => {
    const now = Date.now();
    const past = now - 1_000;
    const future = now + 3 * HOUR_MS;
    await sqlRun(
      `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, disposition, created_at, expires_at)
       VALUES ('reading-request', 'r-old', 'f', 'accepted', ?, ?), ('reading-request', 'r-new', 'f', 'accepted', ?, ?)`,
      past, past, now, future,
    );
    await sqlRun(`INSERT INTO budget_windows (scope_key, count, window_seconds, expires_at) VALUES ('w-old', 1, 60, ?), ('w-new', 1, 60, ?)`, past, future);
    await sqlRun(`INSERT INTO budget_members (plan_key, member, expires_at) VALUES ('p', 'm-old', ?), ('p', 'm-new', ?)`, past, future);
    await sqlRun(`INSERT INTO deletion_fences (kind, target_id, deleted_at, expires_at) VALUES ('study', 'f-old', ?, ?), ('study', 'f-new', ?, ?)`, past, past, now, future);
    await sqlRun(
      `INSERT INTO participant_links (id, study_id, study_revision, created_at, expires_at, label) VALUES
       ('l-old', 's', 1, ?, ?, 'Old'), ('l-recent', 's', 1, ?, ?, 'Recent'), ('l-never', 's', 1, ?, NULL, 'Never')`,
      past, now - LINK_CLEANUP_GRACE_MS - 1, past, past, past,
    );

    const old = now - ANALYSIS_TERMINAL_JOB_RETENTION_MS - 1;
    await sqlRun(
      `INSERT INTO analysis (interview_id, status, current_generation, attempts, last_attempt_at, recovery_required, synthesis_json, provenance_json, updated_at)
       VALUES ('iv-5x', 'complete', 2, 2, ?, 0, '{}', '{}', ?)`,
      old, old,
    );
    await sqlRun(
      `INSERT INTO analysis_jobs (job_id, interview_id, generation, recovery_epoch, state, input_json, requested_provider,
         requested_model, allocated_at, updated_at, dispatch_state, dispatch_attempts, terminal_at)
       VALUES ('job-old-1', 'iv-5x', 1, ?, 'failed', '{}', 'openai', 'gpt', ?, ?, 'none', 1, ?),
              ('job-cur-2', 'iv-5x', 2, ?, 'complete', '{}', 'openai', 'gpt', ?, ?, 'none', 1, ?)`,
      testEnv.ANALYSIS_RECOVERY_EPOCH, old, old, old,
      testEnv.ANALYSIS_RECOVERY_EPOCH, old, old, old,
    );

    await fireAlarm();
    const keys = async (query: string) => (await sqlRows<{ k: string }>(query)).map((row) => row.k).sort();
    expect(await keys(`SELECT key_digest AS k FROM idempotency_receipts`)).toEqual(['r-new']);
    expect(await keys(`SELECT scope_key AS k FROM budget_windows`)).toEqual(['w-new']);
    expect(await keys(`SELECT member AS k FROM budget_members`)).toEqual(['m-new']);
    expect(await keys(`SELECT target_id AS k FROM deletion_fences`)).toEqual(['f-new']);
    expect(await keys(`SELECT id AS k FROM participant_links`)).toEqual(['l-never', 'l-recent']);
    const remainingJobs = await sqlRows<{ job_id: string }>(`SELECT job_id FROM analysis_jobs ORDER BY job_id`);
    expect(remainingJobs).toEqual([{ job_id: 'job-cur-2' }]);
    const alarm = await currentAlarm();
    expect(alarm).not.toBeNull();
    expect(alarm as number).toBeLessThanOrEqual(future);
    expect(alarm as number).toBeGreaterThanOrEqual(now + CLEANUP_INTERVAL_MS - 1_000);
  });

  it('bounds cleanup per alarm and re-arms immediately when a batch was full', async () => {
    const past = Date.now() - 1_000;
    for (let index = 0; index < CLEANUP_BATCH + 5; index += 1) {
      await sqlRun(
        `INSERT INTO idempotency_receipts (operation_family, key_digest, fingerprint, disposition, created_at, expires_at)
         VALUES ('reading-request', ?, '1', 'accepted', ?, ?)`,
        `r-${index}`, past, past,
      );
    }
    const left = await runInDurableObject(workspaceStub(), async (_instance, state) => {
      await runAlarm(workspaceContext(state), undefined);
      return state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM idempotency_receipts`).one().n;
    });
    expect(left).toBe(5);
    await vi.waitFor(async () => expect(await sqlRows(`SELECT key_digest FROM idempotency_receipts`)).toHaveLength(0), { timeout: 5_000, interval: 25 });
  });
});
