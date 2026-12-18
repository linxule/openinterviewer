// Fault cuts no other workers test covers: the throw-after-alarm rollback on
// the production object's own storage, the bootstrap metadata write that
// follows the migrations, and the watchdog's per-run epoch fence. Real workerd
// SQLite and alarms.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { testEnv, workspaceStub } from './helpers';
import { CONVERSION_SCHEMA_VERSION, MIGRATIONS, POST_CONVERSION_MIGRATIONS } from '../../cloudflare/workspace/schema';
import {
  captureQueue,
  currentAlarm,
  installProviderFixture,
  jobRow,
  OWNER_ACTOR,
  resetWorkspace,
  seedJob,
  sqlRun,
  type QueueCapture,
} from './jobFixtures';

const OTHER_EPOCH = 'ep_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

let queue: QueueCapture;

beforeEach(async () => {
  await resetWorkspace();
  queue = captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('M0 transaction cut on the WorkspaceStore storage', () => {
  it('M0: a throw after SQL and an awaited setAlarm inside storage.transaction rolls back both on the WorkspaceStore storage', async () => {
    const observed = await runInDurableObject(workspaceStub(), async (_instance, state) => {
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS m0_probe_rows (id TEXT PRIMARY KEY)`);
      const alarmBefore = await state.storage.getAlarm();
      let error: string | null = null;
      try {
        await state.storage.transaction(async () => {
          state.storage.sql.exec(`INSERT INTO m0_probe_rows (id) VALUES ('rolled-back')`);
          await state.storage.setAlarm(Date.now() + 10 * 60_000);
          throw new Error('injected after the alarm write');
        });
      } catch (caught) {
        error = (caught as Error).message;
      }
      return {
        alarmBefore,
        error,
        rows: state.storage.sql.exec(`SELECT id FROM m0_probe_rows`).toArray(),
        alarmAfter: await state.storage.getAlarm(),
      };
    });
    expect(observed.error).toBe('injected after the alarm write');
    expect(observed.rows).toEqual([]);
    expect(observed.alarmBefore).toBeNull();
    expect(observed.alarmAfter).toBeNull();
  });
});

describe('bootstrap metadata after the migrations', () => {
  it('an object whose migrations committed but whose metadata insert never ran initializes it on the next start without re-running migrations', async () => {
    const stub = workspaceStub();
    expect(await stub.readiness()).toEqual({ status: 'ready', maintenance: 'open' });
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM workspace_meta`);
    });
    await evictDurableObject(stub);

    expect(await workspaceStub().readiness()).toEqual({ status: 'ready', maintenance: 'open' });
    const after = await runInDurableObject(workspaceStub(), (_instance, state) => ({
      meta: state.storage.sql.exec(`SELECT workspace_id, activated_epoch, maintenance_state FROM workspace_meta`).toArray(),
      ledger: state.storage.sql.exec(`SELECT version FROM schema_migrations ORDER BY version`).toArray(),
    }));
    expect(after.meta).toEqual([{
      workspace_id: testEnv.WORKSPACE_ID,
      activated_epoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      maintenance_state: 'open',
    }]);
    expect(after.ledger).toEqual([
      ...MIGRATIONS.map((migration) => ({ version: migration.version })),
      { version: CONVERSION_SCHEMA_VERSION },
      ...POST_CONVERSION_MIGRATIONS.map((migration) => ({ version: migration.version })),
    ]);
  });
});

describe('watchdog epoch fence', () => {
  it('a due run still carrying another recovery epoch is settled recovery-required by the alarm, never dispatched', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    await sqlRun(`UPDATE analysis_runs SET recovery_epoch = ?, next_due_at = ? WHERE id = ?`, OTHER_EPOCH, Date.now() - 1, job.runId);
    expect(await currentAlarm()).not.toBeNull();
    expect(await runDurableObjectAlarm(workspaceStub())).toBe(true);

    expect(queue.messages).toEqual([]);
    expect(provider.requests).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'recovery-required', failure_kind: 'timeout', next_due_at: null });
    const readings = await workspaceStub().listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId });
    expect(readings).toMatchObject({
      status: 'readings',
      readings: [{ runId: job.runId, generation: 1, state: 'recovery-required' }],
    });
  });
});
