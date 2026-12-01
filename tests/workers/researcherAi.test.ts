// Researcher AI budget in the real WorkspaceStore (workerd SQLite): the
// admitResearcherAiRequest RPC (check-all-then-charge in one transaction,
// first-consumption windows, the researcher-ai maintenance gate), key domain
// separation through the durable client, and requestReading's charge, taken
// only when a new generation is allocated.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { createDurableWorkspaceMethods, createDurableWorkspaceStore } from '../../src/lib/storage/durableObject';
import { testEnv, workspaceStub } from './helpers';
import { count, randomHex64, setMaintenance, sql, T0 } from './fixtures';
import {
  captureQueue,
  mutationSeq,
  OWNER_ACTOR,
  resetWorkspace,
  seedInterview,
  seedJob,
  sqlRows,
  type SeededInterview,
} from './jobFixtures';

const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';

beforeEach(async () => {
  await resetWorkspace();
  captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function realStore() {
  return createDurableWorkspaceStore({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: SALT,
  });
}

function realMethods() {
  return createDurableWorkspaceMethods({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: SALT,
  });
}

describe('admitResearcherAiRequest', () => {
  it('a denial reports the 0-based rejected row and mutates no scope', async () => {
    const session = randomHex64();
    const workspace = randomHex64();
    const counters = [
      { key: session, maximum: 1, windowSeconds: 3_600 },
      { key: workspace, maximum: 100, windowSeconds: 86_400 },
    ];
    expect(await workspaceStub().admitResearcherAiRequest({ operation: 'aggregate', counters, now: T0 })).toEqual({ status: 'admitted' });
    const before = await sql(`SELECT * FROM budget_windows ORDER BY scope_key`);

    expect(await workspaceStub().admitResearcherAiRequest({ operation: 'aggregate', counters, now: T0 + 1_000 }))
      .toEqual({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 3_599 });
    expect(await sql(`SELECT * FROM budget_windows ORDER BY scope_key`)).toEqual(before);
  });

  it('a window opens at first consumption, never slides and restarts after it expires', async () => {
    const counters = [{ key: randomHex64(), maximum: 2, windowSeconds: 600 }];
    const admit = (now: number) => workspaceStub().admitResearcherAiRequest({ operation: 'greeting', counters, now });
    expect(await admit(T0)).toEqual({ status: 'admitted' });
    expect(await admit(T0 + 300_000)).toEqual({ status: 'admitted' });
    expect(await admit(T0 + 599_999)).toEqual({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 1 });
    expect(await admit(T0 + 600_000)).toEqual({ status: 'admitted' });
    expect(await sql(`SELECT count, window_seconds, expires_at FROM budget_windows`))
      .toEqual([{ count: 1, window_seconds: 600, expires_at: T0 + 1_200_000 }]);
  });

  it('concurrent admissions never exceed the maximum', async () => {
    const counters = [{ key: randomHex64(), maximum: 3, windowSeconds: 3_600 }];
    const outcomes = await Promise.all(Array.from({ length: 10 }, () =>
      workspaceStub().admitResearcherAiRequest({ operation: 'followup', counters, now: T0 })));
    expect(outcomes.filter((outcome) => outcome.status === 'admitted')).toHaveLength(3);
    expect(outcomes.filter((outcome) => outcome.status === 'limited')).toHaveLength(7);
    expect(await sql(`SELECT count FROM budget_windows`)).toEqual([{ count: 3 }]);
  });

  it('an unknown operation, raw keys or no counters are refused without a write', async () => {
    const valid = [{ key: randomHex64(), maximum: 5, windowSeconds: 60 }];
    const stub = workspaceStub();
    expect(await stub.admitResearcherAiRequest({ operation: 'save' as never, counters: valid, now: T0 })).toEqual({ status: 'unavailable' });
    expect(await stub.admitResearcherAiRequest({
      operation: 'synthesis',
      counters: [{ key: 'researcher-ai:synthesis:researcher:86400:workspace', maximum: 5, windowSeconds: 60 }],
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await stub.admitResearcherAiRequest({ operation: 'synthesis', counters: [], now: T0 })).toEqual({ status: 'unavailable' });
    expect(await count('budget_windows')).toBe(0);
  });

  it('the researcher-ai gate admits while open or draining and holds while frozen or in recovery', async () => {
    const counters = [{ key: randomHex64(), maximum: 50, windowSeconds: 60 }];
    const admit = () => workspaceStub().admitResearcherAiRequest({ operation: 'interview', counters, now: T0 });
    for (const state of ['open', 'draining'] as const) {
      await setMaintenance(state);
      expect(await admit(), state).toEqual({ status: 'admitted' });
    }
    for (const state of ['frozen', 'recovery'] as const) {
      await setMaintenance(state);
      expect(await admit(), state).toEqual({ status: 'held', reason: 'maintenance' });
    }
    expect(await sql(`SELECT count FROM budget_windows`)).toEqual([{ count: 2 }]);
  });

  it('researcher AI client refuses participant-prefixed keys and salts researcher keys cleanly', async () => {
    const store = realStore();
    const participant = [{ key: 'rate-limit:greeting:session:600:subject', maximum: 1, windowSeconds: 600 }];
    const researcher = [{ key: 'researcher-ai:greeting:session:600:subject', maximum: 1, windowSeconds: 600 }];
    expect(await store.admitResearcherAiRequest({ operation: 'greeting', counters: participant, now: T0 })).toEqual({ status: 'unavailable' });
    expect(await count('budget_windows')).toBe(0);

    expect(await store.admitResearcherAiRequest({ operation: 'greeting', counters: researcher, now: T0 })).toEqual({ status: 'admitted' });
    expect(await sql<{ scope_key: string; count: number }>(`SELECT scope_key, count FROM budget_windows`)).toEqual([
      { scope_key: createHmac('sha256', SALT).update(researcher[0].key).digest('hex'), count: 1 },
    ]);
  });
});

describe('requestReading researcher AI charge', () => {
  function readingInput(
    seeded: SeededInterview,
    counters: Array<{ key: string; maximum: number; windowSeconds: number }>,
    overrides: Partial<{ expectedGeneration: number; idempotencyKey: string; interviewId: string; now: number }> = {},
  ) {
    return {
      actor: OWNER_ACTOR,
      interviewId: overrides.interviewId ?? seeded.interviewId,
      expectedGeneration: overrides.expectedGeneration ?? 0,
      idempotencyKey: overrides.idempotencyKey ?? `key-${crypto.randomUUID()}`,
      budget: { counters },
      now: overrides.now ?? Date.now(),
    };
  }

  const windowCount = async (key: string) =>
    (await sqlRows<{ count: number }>(`SELECT count FROM budget_windows WHERE scope_key = ?`, key))[0]?.count ?? 0;

  it('only a newly allocated generation is charged; a receipt replay and existing active work are free', async () => {
    const seeded = await seedInterview();
    const key = randomHex64();
    const counters = [{ key, maximum: 100, windowSeconds: 3_600 }];
    const stub = workspaceStub();
    const input = readingInput(seeded, counters);

    expect(await stub.requestReading(input)).toMatchObject({ status: 'accepted', generation: 1 });
    expect(await windowCount(key)).toBe(1);

    expect(await stub.requestReading({ ...input, now: Date.now() })).toMatchObject({ status: 'accepted', generation: 1 });
    expect(await stub.requestReading(readingInput(seeded, counters, { expectedGeneration: 1 })))
      .toMatchObject({ status: 'existing', generation: 1 });
    expect(await windowCount(key)).toBe(1);
  });

  it('a refusal before allocation (state changed, missing interview) is never charged', async () => {
    const seeded = await seedInterview();
    const counters = [{ key: randomHex64(), maximum: 100, windowSeconds: 3_600 }];
    const stub = workspaceStub();
    expect(await stub.requestReading(readingInput(seeded, counters, { expectedGeneration: 4 }))).toEqual({ status: 'state-changed' });
    expect(await stub.requestReading(readingInput(seeded, counters, { interviewId: 'interview-missing' }))).toEqual({ status: 'not-found' });
    expect(await count('budget_windows')).toBe(0);
  });

  it('an exhausted budget is limited and allocates nothing: no run, receipt or sequence bump', async () => {
    const seeded = await seedInterview();
    const counters = [
      { key: randomHex64(), maximum: 100, windowSeconds: 3_600 },
      { key: randomHex64(), maximum: 0, windowSeconds: 86_400 },
    ];
    const sequence = await mutationSeq();

    expect(await workspaceStub().requestReading(readingInput(seeded, counters))).toEqual({ status: 'limited', retryAfterSeconds: 86_400 });

    expect(await count('analysis_runs', 'interview_id = ?', seeded.interviewId)).toBe(0);
    expect(await count('idempotency_receipts')).toBe(0);
    expect(await count('budget_windows')).toBe(0);
    expect(await mutationSeq()).toBe(sequence);
  });

  it('malformed budget counters refuse the request without allocating', async () => {
    const seeded = await seedInterview();
    const outcome = await workspaceStub().requestReading(
      readingInput(seeded, [{ key: 'researcher-ai:analysis:researcher:86400:workspace', maximum: 1, windowSeconds: 1 }]),
    );
    expect(outcome).toEqual({ status: 'invalid' });
    expect(await count('analysis_runs')).toBe(0);
  });

  it('the durable client charges the salted counters through requestReading', async () => {
    const seeded = await seedJob();
    await sql(`UPDATE analysis_runs SET state = 'failed', failure_kind = 'provider', next_due_at = NULL WHERE id = ?`, seeded.runId);
    const rawKey = 'researcher-ai:analysis:researcher:86400:workspace';

    const outcome = await realMethods().requestReading({
      actor: OWNER_ACTOR,
      interviewId: seeded.interviewId,
      expectedGeneration: 1,
      idempotencyKey: `key-${crypto.randomUUID()}`,
      budget: { counters: [{ key: rawKey, maximum: 500, windowSeconds: 86_400 }] },
      now: Date.now(),
    });

    expect(outcome).toMatchObject({ status: 'accepted', generation: 2 });
    expect(await sql(`SELECT scope_key, count FROM budget_windows`))
      .toEqual([{ scope_key: createHmac('sha256', SALT).update(rawKey).digest('hex'), count: 1 }]);
  });
});
