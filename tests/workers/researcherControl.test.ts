// Synthetic release regressions through the actual production DO RPC boundary:
// 6.0 collection pause/resume, study deletion cascades, and durable exploration
// notebooks (reservation, CAS completion, quota, recovery activation, freeze).
import { beforeEach, describe, expect, it } from 'vitest';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { MAX_EXPLORATION_QUESTION_CHARS, type ExplorationAnswer, type ExplorationReservation } from '../../src/lib/exploration/types';
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from '../../cloudflare/workspace/schema';
import { applyMigrations } from '../../cloudflare/workspace/migrate';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import { createDurableWorkspaceStore } from '../../src/lib/storage/durableObject';
import { makeProtocol } from '../fixtures/protocol';
import { testEnv, workspaceStub } from './helpers';
import { count, mutationSeq, randomHex64, sql, T0 } from './fixtures';
import { DEFAULT_PROJECT_ID, OWNER_ACTOR, resetWorkspace, seedInterview } from './jobFixtures';

beforeEach(async () => {
  await resetWorkspace();
});

const byOwner = <T>(input: T) => ({ actor: OWNER_ACTOR, input });

async function notebook() {
  const seeded = await seedInterview();
  const answer: ExplorationAnswer = {
    id: crypto.randomUUID(),
    studyId: seeded.studyId,
    question: 'What synthetic concern is overlooked?',
    scope: {
      studyId: seeded.studyId,
      selection: {},
      sources: [{ interviewId: seeded.interviewId, studyRevision: 1, contentHash: randomHex64() }],
      totalSaved: 1,
      selectedCount: 1,
      excludedCount: 0,
      unknownProfileCount: 0,
      pendingAnalysisCount: 0,
      sourceFingerprint: randomHex64(),
    },
    createdAt: T0,
    updatedAt: T0,
    status: 'running',
    requestFingerprint: randomHex64(),
  };
  const reservation: ExplorationReservation = { answer, keyDigest: randomHex64(), expectedStudyRevision: 1 };
  return { seeded, studyId: seeded.studyId, interviewId: seeded.interviewId, answer, reservation };
}

const RESULT = {
  answer: 'A synthetic overlooked concern.',
  findings: [],
  limitations: ['Synthetic fixture only.'],
};
const EXECUTION = { provider: 'openai' as const, requestedModel: 'gpt-6.1-sol', model: 'gpt-fixture' };

/** Invoke the real RPC, then lose exactly its first committed reply. */
function loseCommittedReply(method: string) {
  let loseReply = true;
  return createDurableWorkspaceStore({
    namespace: {
      getByName: () => {
        const target = workspaceStub() as unknown as Record<string, (input: unknown) => Promise<unknown>>;
        return new Proxy({}, {
          get: (_unused, operation: string) => async (input: unknown) => {
            const result = await target[operation](input);
            if (operation === method && loseReply) {
              loseReply = false;
              throw new Error('synthetic committed reply loss');
            }
            return result;
          },
        });
      },
    },
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: 'synthetic-notebook-fault-salt',
  }).exploration(OWNER_ACTOR);
}

describe('researcher control and durable notebooks', () => {
  it('collection pause/resume retains live link authority without advancing study revision; revoked links never revive', async () => {
    const stub = workspaceStub();
    const studyId = crypto.randomUUID();
    expect(await stub.saveRevision({
      actor: OWNER_ACTOR,
      projectId: DEFAULT_PROJECT_ID,
      studyId,
      expectedRevision: 0,
      protocol: makeProtocol({ name: 'Pause study' }),
      idempotencyKey: 'pause-study-key-0001',
      now: T0,
    })).toMatchObject({ status: 'saved', revision: 1 });
    expect(await stub.setCollecting({ actor: OWNER_ACTOR, studyId, collecting: 'open', now: T0 })).toMatchObject({ status: 'set' });

    const activeLinkId = randomHex64();
    const revokedLinkId = randomHex64();
    expect(await stub.createLink({ actor: OWNER_ACTOR, studyId, linkId: activeLinkId, label: 'Active', expiresAt: null, now: T0 }))
      .toMatchObject({ status: 'created' });
    expect(await stub.createLink({ actor: OWNER_ACTOR, studyId, linkId: revokedLinkId, label: 'Revoked', expiresAt: null, now: T0 }))
      .toMatchObject({ status: 'created' });
    expect(await stub.revokeLink({ actor: OWNER_ACTOR, linkId: revokedLinkId, now: T0 })).toMatchObject({ status: 'revoked' });

    expect(await stub.setCollecting({ actor: OWNER_ACTOR, studyId, collecting: 'paused', now: T0 + 1 })).toMatchObject({ status: 'set' });
    expect(await stub.readStudy({ actor: OWNER_ACTOR, studyId })).toMatchObject({ status: 'found', study: { revision: 1, collecting: 'paused' } });
    expect(await stub.enterLink({ linkId: activeLinkId, now: T0 + 1, presentedSessions: [] })).toEqual({ status: 'paused' });
    expect(await stub.enterLink({ linkId: revokedLinkId, now: T0 + 1, presentedSessions: [] })).toEqual({ status: 'revoked' });

    expect(await stub.setCollecting({ actor: OWNER_ACTOR, studyId, collecting: 'open', now: T0 + 2 })).toMatchObject({ status: 'set' });
    expect(await stub.readStudy({ actor: OWNER_ACTOR, studyId })).toMatchObject({ status: 'found', study: { revision: 1, collecting: 'open' } });
    expect(await stub.enterLink({ linkId: activeLinkId, now: T0 + 2, presentedSessions: [] })).toMatchObject({ status: 'offered', revision: 1 });
    expect(await stub.enterLink({ linkId: revokedLinkId, now: T0 + 2, presentedSessions: [] })).toEqual({ status: 'revoked' });
  });

  it('reads previously saved payloads without applying new entry limits, but refuses a mismatched row identity', async () => {
    const { reservation, studyId, answer } = await notebook();
    const stored = { ...answer, promptVersion: 1, question: 'Q'.repeat(MAX_EXPLORATION_QUESTION_CHARS + 1) };
    const store = workspaceStub();
    expect(await store.reserveExploration(byOwner({ ...reservation, answer: stored }))).toEqual({ status: 'unavailable' });
    expect((await store.reserveExploration(byOwner(reservation))).status).toBe('created');
    await sql('UPDATE exploration_answers SET record_json = ? WHERE id = ?', JSON.stringify({ ...stored, unknownField: true }), answer.id);

    const client = createDurableWorkspaceStore({
      namespace: testEnv.WORKSPACE_STORE, workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '', rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    }).exploration(OWNER_ACTOR);
    const identity = { studyId, answerId: answer.id };
    expect(await client.get(identity)).toEqual({ status: 'found', answer: stored });
    expect(await client.lookup({ studyId, keyDigest: reservation.keyDigest, requestFingerprint: answer.requestFingerprint }))
      .toEqual({ status: 'found', answer: stored });
    expect(await client.list({ studyId, maximum: 1 })).toEqual({ status: 'ok', answers: [stored] });
    expect(await store.readExportStudy({ actor: OWNER_ACTOR, studyId })).toMatchObject({ status: 'found', explorations: [stored] });

    await sql('UPDATE exploration_answers SET record_json = ? WHERE id = ?', JSON.stringify({ ...stored, id: 'another' }), answer.id);
    expect(await client.get(identity)).toEqual({ status: 'unavailable' });
  });

  it('reservation replay returns its original attempt after refresh/eviction and rejects fingerprint reuse', async () => {
    const { reservation, studyId, answer } = await notebook();
    expect(await workspaceStub().reserveExploration(byOwner(reservation))).toEqual({ status: 'created', answer });
    await evictDurableObject(workspaceStub());
    expect(await workspaceStub().reserveExploration(byOwner({ ...reservation, answer: { ...answer, id: crypto.randomUUID() } }))).toEqual({ status: 'replay', answer });
    expect(await workspaceStub().saveRevision({
      actor: OWNER_ACTOR,
      studyId,
      expectedRevision: 1,
      protocol: makeProtocol({ name: 'Edited after answer' }),
      idempotencyKey: 'edit-after-answer-01',
      now: T0 + 1,
    })).toMatchObject({ status: 'saved', revision: 2 });
    expect(await workspaceStub().lookupExploration(byOwner({ studyId, keyDigest: reservation.keyDigest, requestFingerprint: answer.requestFingerprint }))).toEqual({ status: 'found', answer });
    expect(await workspaceStub().reserveExploration(byOwner({ ...reservation, answer: { ...answer, requestFingerprint: randomHex64() } }))).toEqual({ status: 'key-reuse' });
    expect(await workspaceStub().listExplorations(byOwner({ studyId, maximum: 500 }))).toEqual({ status: 'ok', answers: [answer] });
    expect(await count('exploration_answers')).toBe(1);
    expect(await count('budget_windows')).toBe(0);
  });

  it('checks current project authority on notebook reads, reservation replays and settlement', async () => {
    const { answer, reservation, studyId } = await notebook();
    const actor = { kind: 'person', email: 'collaborator@example.test' } as const;
    const stub = workspaceStub();
    const added = await stub.addMember({ actor: OWNER_ACTOR, projectId: DEFAULT_PROJECT_ID, email: actor.email, role: 'write', now: T0 });
    if (added.status !== 'added') throw new Error(added.status);
    const client = createDurableWorkspaceStore({
      namespace: testEnv.WORKSPACE_STORE, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: 'synthetic-salt',
    }).exploration(actor);
    expect(await client.reserve(reservation)).toMatchObject({ status: 'created' });
    const id = { studyId, answerId: answer.id, requestFingerprint: answer.requestFingerprint };
    await stub.removeMember({ actor: OWNER_ACTOR, projectId: DEFAULT_PROJECT_ID, personId: added.person.id });
    expect(await client.lookup({ studyId, keyDigest: reservation.keyDigest, requestFingerprint: id.requestFingerprint })).toEqual({ status: 'study-not-found' });
    expect(await client.list({ studyId, maximum: 10 })).toEqual({ status: 'study-not-found' });
    expect(await client.get({ studyId, answerId: id.answerId })).toEqual({ status: 'study-not-found' });
    expect(await client.reserve(reservation)).toEqual({ status: 'study-not-found' });
    expect(await client.complete({ ...id, result: RESULT, execution: EXECUTION, now: T0 + 1 })).toEqual({ status: 'study-not-found' });
    expect(await client.fail({ ...id, status: 'failed', failureKind: 'storage', now: T0 + 1 })).toEqual({ status: 'study-not-found' });
  });

  it('retires receipts for an interview’s notebook answers when the interview is removed', async () => {
    const { reservation, interviewId } = await notebook();
    const stub = workspaceStub();
    expect(await stub.reserveExploration(byOwner(reservation))).toMatchObject({ status: 'created' });
    expect(await stub.deleteInterview({ actor: OWNER_ACTOR, interviewId, now: T0 + 1 })).toMatchObject({ status: 'deleted' });
    expect(await sql(`SELECT disposition, result_json FROM idempotency_receipts WHERE operation_family = 'exploration' AND key_digest = ?`, reservation.keyDigest))
      .toEqual([{ disposition: 'deleted', result_json: null }]);
    expect(await runInDurableObject(stub, (_instance, state) => danglingReferences(state.storage.sql))).toEqual({});
  });

  it('a notebook receipt write failure rolls back reservation content and permits one same-key retry', async () => {
    const { reservation, answer } = await notebook();
    const before = await mutationSeq();
    await sql(`CREATE TRIGGER notebook_fail_receipt BEFORE INSERT ON idempotency_receipts
      WHEN NEW.operation_family = 'exploration' BEGIN SELECT RAISE(ABORT, 'synthetic receipt write failure'); END`);
    expect(await workspaceStub().reserveExploration(byOwner(reservation))).toEqual({ status: 'unavailable' });
    expect(await count('exploration_answers')).toBe(0);
    expect(await count('idempotency_receipts', "operation_family = 'exploration'")).toBe(0);
    expect(await mutationSeq()).toBe(before);
    await sql('DROP TRIGGER notebook_fail_receipt');
    expect(await workspaceStub().reserveExploration(byOwner(reservation))).toEqual({ status: 'created', answer });
    expect(await workspaceStub().reserveExploration(byOwner(reservation))).toEqual({ status: 'replay', answer });
    expect(await count('exploration_answers')).toBe(1);
    expect(await count('budget_windows')).toBe(0);
  });

  it('a committed notebook reservation with a lost RPC reply replays after eviction without another attempt or charge', async () => {
    const { reservation, answer } = await notebook();
    const store = loseCommittedReply('reserveExploration');
    expect(await store.reserve(reservation)).toEqual({ status: 'unavailable' });
    const committed = await mutationSeq();
    await evictDurableObject(workspaceStub());
    expect(await store.reserve({ ...reservation, answer: { ...answer, id: crypto.randomUUID() } })).toEqual({ status: 'replay', answer });
    expect(await mutationSeq()).toBe(committed);
    expect(await count('exploration_answers')).toBe(1);
    expect(await count('idempotency_receipts', "operation_family = 'exploration'")).toBe(1);
    expect(await count('budget_windows')).toBe(0);
  });

  it('a mutation-sequence failure rolls back both notebook completion and failure settlement', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const before = await mutationSeq();
    const identity = { studyId: answer.studyId, answerId: answer.id, requestFingerprint: answer.requestFingerprint };
    await sql(`CREATE TRIGGER notebook_fail_mutation BEFORE UPDATE OF mutation_seq ON workspace_meta
      BEGIN SELECT RAISE(ABORT, 'synthetic mutation write failure'); END`);
    expect(await workspaceStub().completeExploration(byOwner({ ...identity, result: RESULT, execution: EXECUTION, now: T0 + 1 }))).toEqual({ status: 'unavailable' });
    expect(await workspaceStub().failExploration(byOwner({ ...identity, status: 'failed', failureKind: 'provider', now: T0 + 1 }))).toEqual({ status: 'unavailable' });
    expect(await workspaceStub().getExploration(byOwner(identity))).toEqual({ status: 'found', answer });
    expect(await mutationSeq()).toBe(before);
    await sql('DROP TRIGGER notebook_fail_mutation');
    expect(await workspaceStub().completeExploration(byOwner({ ...identity, result: RESULT, execution: EXECUTION, now: T0 + 2 }))).toMatchObject({ status: 'saved', answer: { status: 'complete' } });
  });

  it('committed notebook settlements with lost RPC replies replay unchanged without another paid attempt', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const identity = { studyId: answer.studyId, answerId: answer.id, requestFingerprint: answer.requestFingerprint };
    const failure = { ...identity, status: 'recovery-required' as const, failureKind: 'storage', now: T0 + 1 };
    const failingStore = loseCommittedReply('failExploration');
    expect(await failingStore.fail(failure)).toEqual({ status: 'unavailable' });
    const failureSequence = await mutationSeq();
    await evictDurableObject(workspaceStub());
    expect(await failingStore.fail({ ...failure, now: T0 + 2 })).toMatchObject({ status: 'saved', answer: { status: 'recovery-required', updatedAt: T0 + 1 } });
    expect(await mutationSeq()).toBe(failureSequence);
    const completion = { ...identity, result: RESULT, execution: EXECUTION, now: T0 + 3 };
    const completingStore = loseCommittedReply('completeExploration');
    expect(await completingStore.complete(completion)).toEqual({ status: 'unavailable' });
    const completedSequence = await mutationSeq();
    await evictDurableObject(workspaceStub());
    expect(await completingStore.complete({ ...completion, now: T0 + 4 })).toMatchObject({ status: 'saved', answer: { status: 'complete', updatedAt: T0 + 3, result: RESULT, execution: EXECUTION } });
    expect(await mutationSeq()).toBe(completedSequence);
    expect(await count('exploration_answers')).toBe(1);
    expect(await count('budget_windows')).toBe(0);
  });

  it('reserve refuses changed revision, foreign sources and missing ancestry without writes', async () => {
    const { reservation, studyId, answer } = await notebook();
    expect(await workspaceStub().reserveExploration(byOwner({ ...reservation, expectedStudyRevision: 2 }))).toEqual({ status: 'revision-stale' });
    const other = await notebook();
    expect(await workspaceStub().reserveExploration(byOwner({ ...reservation, answer: { ...answer, scope: { ...answer.scope, sources: other.answer.scope.sources } } }))).toEqual({ status: 'unavailable' });
    expect(await workspaceStub().reserveExploration(byOwner({ ...reservation, answer: { ...answer, parentAnswerId: crypto.randomUUID() } }))).toEqual({ status: 'unavailable' });
    expect(await count('exploration_answers', 'study_id = ?', studyId)).toBe(0);
  });

  it('save-only recovery persists one answer/provenance and protects it from changed settlement', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const identity = { studyId: answer.studyId, answerId: answer.id, requestFingerprint: answer.requestFingerprint };
    expect((await workspaceStub().failExploration(byOwner({ ...identity, status: 'recovery-required', failureKind: 'storage', now: T0 + 1 }))).status).toBe('saved');
    const completion = { ...identity, result: RESULT, execution: EXECUTION, now: T0 + 2 };
    const saved = await workspaceStub().completeExploration(byOwner(completion));
    expect(saved).toMatchObject({ status: 'saved', answer: { ...answer, status: 'complete', result: RESULT, execution: EXECUTION, updatedAt: T0 + 2 } });
    expect(await workspaceStub().completeExploration(byOwner({ ...completion, now: T0 + 3 }))).toEqual(saved);
    expect(await workspaceStub().completeExploration(byOwner({ ...completion, result: { ...RESULT, answer: 'Changed result' } }))).toEqual({ status: 'conflict' });
    expect(await workspaceStub().failExploration(byOwner({ ...identity, status: 'failed', failureKind: 'provider', now: T0 + 3 }))).toEqual({ status: 'conflict' });
  });

  it('populated deletion cascades all content, consumes receipts, fences replays, preserves another study and leaves zero dangling references', async () => {
    const { reservation, studyId, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const other = await notebook();
    expect(await workspaceStub().getExploration(byOwner({ studyId, answerId: answer.id }))).toEqual({ status: 'found', answer });
    expect(await workspaceStub().deleteStudy({ actor: OWNER_ACTOR, studyId, now: T0 + 2 })).toEqual({ status: 'deleted' });
    expect(await workspaceStub().completeExploration(byOwner({
      studyId,
      answerId: answer.id,
      requestFingerprint: answer.requestFingerprint,
      result: RESULT,
      execution: EXECUTION,
      now: T0 + 3,
    }))).toEqual({ status: 'study-not-found' });
    for (const table of ['interviews', 'participant_links', 'aggregates', 'exploration_answers', 'study_revisions', 'sessions', 'analysis_runs']) {
      expect(await count(table, 'study_id = ?', studyId)).toBe(0);
    }
    expect(await workspaceStub().readStudy({ actor: OWNER_ACTOR, studyId: other.studyId })).toMatchObject({ status: 'found' });
    const dangling = await runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql));
    expect(dangling).toEqual({});
  });

  it('old schema readers fail closed after migration and preserve existing artifacts', async () => {
    const { reservation } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const outcome = await runInDurableObject(workspaceStub(), (_instance, state) => applyMigrations(state.storage, [MIGRATIONS[0]]));
    expect(outcome).toEqual({ status: 'schema-unsupported', storedVersion: CURRENT_SCHEMA_VERSION, reason: 'newer-incompatible' });
    expect(await count('exploration_answers')).toBe(1);
  });

  it('the atomic per-study notebook cap refuses excess work without a receipt or truncated listing', async () => {
    const { reservation, answer } = await notebook();
    await runInDurableObject(workspaceStub(), (_instance, state) => {
      for (let index = 0; index < 500; index += 1) {
        const item = { ...answer, id: `answer-${index}` };
        state.storage.sql.exec(`INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
          VALUES (?, ?, ?, ?, ?, ?, 'running')`, item.id, item.studyId, JSON.stringify(item), item.requestFingerprint, item.createdAt, item.updatedAt);
      }
    });
    expect(await workspaceStub().reserveExploration(byOwner(reservation))).toEqual({ status: 'quota' });
    expect(await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 499 }))).toEqual({ status: 'too-large' });
    const all = await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 500 }));
    expect(all.status === 'ok' && all.answers.length).toBe(500);
    expect(await count('idempotency_receipts', "operation_family = 'exploration'")).toBe(0);
  });

  it('recovery activation classifies a restored running reservation as uncertain, never allocates another attempt', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    const oldEpoch = `ep_${'a'.repeat(32)}`;
    expect(oldEpoch).not.toBe(testEnv.ANALYSIS_RECOVERY_EPOCH);
    await sql(`UPDATE workspace_meta SET maintenance_state = 'recovery', activated_epoch = ?`, oldEpoch);
    expect((await workspaceStub().activateRecoveryEpoch({ expectedActivatedEpoch: oldEpoch, now: T0 + 1 })).status).toBe('activated');
    expect(await workspaceStub().getExploration(byOwner({ studyId: answer.studyId, answerId: answer.id }))).toMatchObject({
      status: 'found', answer: { status: 'recovery-required', failureKind: 'restored-attempt', updatedAt: T0 + 1 },
    });
    expect(await count('exploration_answers')).toBe(1);
    expect(await count('budget_windows')).toBe(0);
  });

  it('a notebook larger than one RPC remains readable through bounded, non-overlapping pages', async () => {
    const { answer } = await notebook();
    const result = {
      answer: 'a'.repeat(20_000),
      findings: Array.from({ length: 12 }, (_, index) => ({
        heading: `Synthetic ${index}`, interpretation: 'b'.repeat(8_000), supporting: [], challenging: [], uncertain: [],
      })),
      limitations: [],
    };
    await runInDurableObject(workspaceStub(), (_instance, state) => {
      for (let index = 0; index < 150; index += 1) {
        const item: ExplorationAnswer = { ...answer, id: `large-answer-${index}`, status: 'complete', result, execution: EXECUTION };
        state.storage.sql.exec(`INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
          VALUES (?, ?, ?, ?, ?, ?, 'complete')`, item.id, item.studyId, JSON.stringify(item), item.requestFingerprint, item.createdAt, item.updatedAt);
      }
    });
    const first = await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 500, pageSize: 25 }));
    if (first.status !== 'ok' || !first.nextCursor) throw new Error('paged notebook refused');
    expect(first.answers).toHaveLength(25);
    const next = await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 500, pageSize: 25, cursor: first.nextCursor }));
    if (next.status !== 'ok') throw new Error('second page refused');
    expect(next.answers).toHaveLength(25);
    expect(new Set([...first.answers, ...next.answers].map((item) => item.id)).size).toBe(50);
    expect(await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 500, pageSize: 26 }))).toEqual({ status: 'unavailable' });
    expect(await workspaceStub().listExplorations(byOwner({ studyId: answer.studyId, maximum: 500, pageSize: 25, cursor: 'bad-cursor' }))).toEqual({ status: 'unavailable' });
  });

  it('operator freeze refuses running notebooks until explicitly classified, without creating another paid attempt', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    expect(await workspaceStub().transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'draining', now: T0 + 1 })).toMatchObject({ status: 'transitioned' });
    expect(await workspaceStub().transitionMaintenance({ expectedState: 'draining', expectedVersion: 1, nextState: 'frozen', now: T0 + 2 }))
      .toEqual({ status: 'in-flight', claimed: 0, started: 0, explorations: 1 });
    expect(await workspaceStub().getExploration(byOwner({ studyId: answer.studyId, answerId: answer.id }))).toEqual({ status: 'found', answer });
    expect(await workspaceStub().transitionMaintenance({ expectedState: 'draining', expectedVersion: 1, nextState: 'frozen', classifyInFlight: true, now: T0 + 3 })).toMatchObject({ status: 'transitioned' });
    expect(await workspaceStub().getExploration(byOwner({ studyId: answer.studyId, answerId: answer.id }))).toMatchObject({ status: 'found', answer: { status: 'recovery-required', failureKind: 'maintenance' } });
    expect(await count('budget_windows')).toBe(0);
  });

  it('a failure after notebook freeze classification rolls back the answer, operator state and audit together', async () => {
    const { reservation, answer } = await notebook();
    await workspaceStub().reserveExploration(byOwner(reservation));
    await workspaceStub().transitionMaintenance({ expectedState: 'open', expectedVersion: 0, nextState: 'draining', now: T0 + 1 });
    const before = await mutationSeq();
    const audits = await count('operator_audit');
    await sql(`CREATE TRIGGER notebook_fail_freeze BEFORE UPDATE OF maintenance_state ON workspace_meta
      WHEN NEW.maintenance_state = 'frozen' BEGIN SELECT RAISE(ABORT, 'synthetic freeze write failure'); END`);
    const freeze = { expectedState: 'draining' as const, expectedVersion: 1, nextState: 'frozen' as const, classifyInFlight: true, now: T0 + 2 };
    expect(await workspaceStub().transitionMaintenance(freeze)).toEqual({ status: 'unavailable' });
    expect(await workspaceStub().getExploration(byOwner({ studyId: answer.studyId, answerId: answer.id }))).toEqual({ status: 'found', answer });
    expect(await sql(`SELECT maintenance_state, maintenance_version FROM workspace_meta`)).toEqual([{ maintenance_state: 'draining', maintenance_version: 1 }]);
    expect(await mutationSeq()).toBe(before);
    expect(await count('operator_audit')).toBe(audits);
    await sql('DROP TRIGGER notebook_fail_freeze');
    expect(await workspaceStub().transitionMaintenance(freeze)).toMatchObject({ status: 'transitioned', state: 'frozen', version: 2 });
    await evictDurableObject(workspaceStub());
    expect(await workspaceStub().transitionMaintenance(freeze)).toEqual({ status: 'already', state: 'frozen', version: 2 });
    expect(await workspaceStub().getExploration(byOwner({ studyId: answer.studyId, answerId: answer.id }))).toMatchObject({ status: 'found', answer: { status: 'recovery-required', failureKind: 'maintenance' } });
    expect(await count('budget_windows')).toBe(0);
  });
});
