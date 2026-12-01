// End-to-end 6.0 readings and cross-case comparisons against the real
// WorkspaceStore Durable Object, scheduler alarm, Queue consumer, provider
// adapters (all 4 dialects) and backup reference checks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import { patternCounts } from '../../src/lib/reading/crossCase';
import { targetKey } from '../../src/lib/reading/types';
import type { AIProviderType } from '../../src/types';
import { makeProtocol } from '../fixtures/protocol';
import { T0, count, sql } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import {
  captureQueue,
  deliver,
  installProviderFixture,
  PROVIDER_MODELS,
  type QueueCapture,
} from './jobFixtures';
import { CODE, OTHER_CODE, STUDY, seedInterview, seedWorkspace } from './marksFixtures';
import { EDITOR, OWNER, READER, asPerson } from './peopleFixtures';

let queue: QueueCapture;

const BUDGET = {
  counters: [{ key: 'a'.repeat(64), maximum: 20, windowSeconds: 3600 }],
};

async function seedCleanInterview(
  id: string,
  said: Parameters<typeof seedInterview>[1],
  options: Parameters<typeof seedInterview>[2] = {},
) {
  const studyId = options.studyId ?? STUDY;
  const num = options.number ?? 1;
  await sql(
    `INSERT OR IGNORE INTO participant_links (id, study_id, label, created_at) VALUES ('link-1', ?, 'Fixture', ?)`,
    studyId,
    T0,
  );
  const turns = await seedInterview(id, said, options);
  await sql(
    `UPDATE studies SET next_interview_number = MAX(next_interview_number, ?) WHERE id = ?`,
    num + 1,
    studyId,
  );
  return turns;
}

async function assertCleanReferences(): Promise<void> {
  const dangling = await runInDurableObject(workspaceStub(), (_instance, state) =>
    danglingReferences(state.storage.sql),
  );
  expect(dangling).toEqual({});
}

async function makeDueNow(runId?: string): Promise<void> {
  const now = Date.now() - 1_000;
  if (runId) {
    await sql('UPDATE analysis_runs SET allocated_at = ?, next_due_at = ? WHERE id = ?', now, now, runId);
  } else {
    await sql('UPDATE analysis_runs SET allocated_at = ?, next_due_at = ? WHERE next_due_at IS NOT NULL', now, now);
  }
  await runInDurableObject(workspaceStub(), async (_instance, state) => {
    await state.storage.setAlarm(Date.now() + 60_000);
  });
}

async function dispatchNextRun(): Promise<{ v: number; workspaceId: string; runId: string; recoveryEpoch: string }> {
  const before = queue.messages.length;
  expect(await runDurableObjectAlarm(workspaceStub())).toBe(true);
  expect(queue.messages.length).toBe(before + 1);
  return queue.messages[queue.messages.length - 1] as {
    v: number;
    workspaceId: string;
    runId: string;
    recoveryEpoch: string;
  };
}

beforeEach(async () => {
  await seedWorkspace();
  queue = captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('6.0 single-interview readings', () => {
  it('finishSession queues a reading, arms the alarm, dispatches an identifier-only envelope, locates quotes and omits manual passages from the prompt', async () => {
    const stub = workspaceStub();
    const liveLinkId = 'b'.repeat(64);
    await sql(
      `INSERT INTO participant_links (id, study_id, label, created_at) VALUES (?, ?, 'Pilot', ?)`,
      liveLinkId,
      STUDY,
      Date.now() - 5_000,
    );
    await sql(`UPDATE studies SET collecting = 'open' WHERE id = ?`, STUDY);
    const sessionDigest = 'd'.repeat(64);
    const started = await stub.startSession({
      sessionDigest,
      linkId: liveLinkId,
      studyId: STUDY,
      revision: 1,
      language: 'en',
      budget: BUDGET,
      now: Date.now() - 3_000,
    });
    expect(started.status).toBe('started');

    // Seed one interviewer turn and one participant answer on this open session, then finish it.
    await sql(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json) VALUES
       (?, 1, ?, 'interviewer', 'What did you drop first?', NULL, '{"covered":["opening"],"revisit":[],"profile":[],"concludes":false,"execution":{"release":"6.0.0","model":"gpt-5.4","routedProvider":null}}'),
       (?, 2, ?, 'participant', 'I stopped writing the status sheet every Friday.', 'msg-1', NULL)`,
      sessionDigest,
      Date.now() - 2_000,
      sessionDigest,
      Date.now() - 1_500,
    );

    const finishedAt = Date.now() + 60_000;
    const fin = await stub.finishSession({ sessionDigest, now: finishedAt });
    expect(fin).toEqual({ status: 'finished' });
    const stateAfter = await stub.sessionState({ sessionDigest, now: finishedAt });
    expect(stateAfter).toMatchObject({ status: 'ended', how: 'finished' });
    const interviewId = (stateAfter as Extract<typeof stateAfter, { status: 'ended' }>).interviewId!;
    expect(interviewId).toEqual(expect.any(String));

    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm).toBe(finishedAt);

    // Add a researcher manual passage BEFORE the reading executes: the model prompt must NOT receive it.
    const manual = await stub.addPassage({
      actor: EDITOR,
      interviewId,
      span: { turn: 2, start: 0, end: 17 },
      code: { codeId: CODE.id },
      now: finishedAt + 10,
    });
    expect(manual.status).toBe('added');

    const provider = installProviderFixture({
      kind: 'success',
      servedModel: 'claude-sonnet-4-6-20260901',
      synthesis: {
        summary: 'Participant dropped the weekly Friday status sheet.',
        passages: [
          {
            turn: 2,
            quote: 'stopped writing the status sheet',
            codeId: CODE.id,
            proposedCode: null,
            reason: 'Names the exact routine dropped.',
          },
          {
            turn: 2,
            quote: 'words the participant never said',
            codeId: null,
            proposedCode: 'Invented routine',
            reason: 'Tests unlocated quote retention.',
          },
        ],
      },
    });

    await makeDueNow();
    const envelope = await dispatchNextRun();
    expect(Object.keys(envelope).sort()).toEqual(['recoveryEpoch', 'runId', 'v', 'workspaceId']);
    expect(JSON.stringify(envelope)).not.toContain('status sheet');

    const delivered = await deliver([envelope]);
    expect(delivered.explicitAcks).toHaveLength(1);
    expect(delivered.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(JSON.stringify(provider.requests[0].body)).not.toContain('I stopped writing"');
    // Prompt includes transcript and codebook, never researcher's manual passage id or span.
    expect(JSON.stringify(provider.requests[0].body)).not.toContain((manual as Extract<typeof manual, { status: 'added' }>).passage.id);

    const listed = await stub.listReadings({ actor: READER, interviewId });
    expect(listed.status).toBe('readings');
    if (listed.status !== 'readings') throw new Error('expected readings');
    expect(listed.readings).toEqual([
      {
        id: expect.any(String),
        interviewId,
        runId: envelope.runId,
        summary: 'Participant dropped the weekly Friday status sheet.',
        generation: 1,
        specRevision: 1,
        state: 'complete',
        execution: {
          release: expect.any(String),
          model: 'claude-sonnet-4-6-20260901',
          routedProvider: null,
        },
        completedAt: expect.any(Number),
      },
    ]);
    // 1 manual passage + 2 model passages (1 located, 1 unlocated with span: null).
    expect(listed.passages).toHaveLength(3);
    const located = listed.passages.find((p) => p.source === 'reading' && p.span !== null);
    const unlocated = listed.passages.find((p) => p.source === 'reading' && p.span === null);
    expect(located).toMatchObject({
      source: 'reading',
      text: 'stopped writing the status sheet',
      code: { codeId: CODE.id },
      span: { turn: 2, start: 2, end: 34 },
    });
    expect(unlocated).toMatchObject({
      source: 'reading',
      text: 'words the participant never said',
      code: { proposed: 'Invented routine' },
      span: null,
    });
    expect(listed.people).toEqual([asPerson(EDITOR)]);
    await assertCleanReferences();
  });

  it('tracks generations, pins specRevision per generation, preserves manual passages once, and enforces role, idempotency and budget', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-1', [
      { i: 'What do you set aside?' },
      { p: 'I skip the afternoon sync and answer async.' },
    ]);
    const manual = await stub.addPassage({
      actor: EDITOR,
      interviewId: 'int-1',
      span: { turn: 2, start: 2, end: 25 },
      code: { codeId: CODE.id },
      now: T0,
    });
    expect(manual.status).toBe('added');

    // Read collaborator cannot request a paid reading.
    expect(
      await stub.requestReading({
        actor: READER,
        interviewId: 'int-1',
        expectedGeneration: 0,
        idempotencyKey: 'key_reader_cannot_run_reading_01',
        budget: BUDGET,
        now: T0,
      }),
    ).toEqual({ status: 'forbidden' });

    // Stale expectedGeneration refused before charging budget.
    expect(
      await stub.requestReading({
        actor: EDITOR,
        interviewId: 'int-1',
        expectedGeneration: 2,
        idempotencyKey: 'key_wrong_expected_generation_01',
        budget: BUDGET,
        now: T0,
      }),
    ).toEqual({ status: 'state-changed' });

    const req1 = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-1',
      expectedGeneration: 0,
      idempotencyKey: 'key_generation_one_request_0001',
      budget: BUDGET,
      now: T0,
    });
    expect(req1).toEqual({ status: 'accepted', runId: expect.any(String), generation: 1 });

    // Duplicate idempotency key replays exact accepted outcome.
    const replay1 = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-1',
      expectedGeneration: 0,
      idempotencyKey: 'key_generation_one_request_0001',
      budget: BUDGET,
      now: T0 + 1,
    });
    expect(replay1).toEqual(req1);

    // Different key while generation 1 is active returns existing.
    const existing1 = await stub.requestReading({
      actor: OWNER,
      interviewId: 'int-1',
      expectedGeneration: 0,
      idempotencyKey: 'key_generation_one_concurrent_2',
      budget: BUDGET,
      now: T0 + 2,
    });
    expect(existing1).toEqual({
      status: 'existing',
      runId: (req1 as Extract<typeof req1, { status: 'accepted' }>).runId,
      generation: 1,
    });

    installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'First reading.',
        passages: [{ turn: 2, quote: 'answer async', codeId: CODE.id, proposedCode: null, reason: 'Async choice.' }],
      },
    });
    await makeDueNow();
    const env1 = await dispatchNextRun();
    await deliver([env1]);

    // Add a new code to advance the study to revision 2, then run generation 2.
    const addedCode = await stub.addCode({
      actor: OWNER,
      studyId: STUDY,
      label: 'Async habit',
      definition: 'Replacing live meetings with written replies.',
      now: T0 + 10,
    });
    expect(addedCode.status).toBe('added');
    const newCodeId = (addedCode as Extract<typeof addedCode, { status: 'added' }>).code.id;

    const req2 = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-1',
      expectedGeneration: 1,
      idempotencyKey: 'key_generation_two_request_0002',
      budget: BUDGET,
      now: T0 + 20,
    });
    expect(req2).toEqual({ status: 'accepted', runId: expect.any(String), generation: 2 });

    installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'Second reading with new codebook.',
        passages: [{ turn: 2, quote: 'skip the afternoon sync', codeId: newCodeId, proposedCode: null, reason: 'Uses new code.' }],
      },
    });
    await makeDueNow((req2 as Extract<typeof req2, { status: 'accepted' }>).runId);
    const env2 = await dispatchNextRun();
    await deliver([env2]);

    const listed = await stub.listReadings({ actor: EDITOR, interviewId: 'int-1' });
    if (listed.status !== 'readings') throw new Error('expected readings');
    expect(listed.readings.map((r) => ({ generation: r.generation, specRevision: r.specRevision, state: r.state }))).toEqual([
      { generation: 1, specRevision: 1, state: 'complete' },
      { generation: 2, specRevision: 2, state: 'complete' },
    ]);
    // Manual passage appears ONCE across both generations.
    expect(listed.passages.filter((p) => p.source === 'person')).toHaveLength(1);
    expect(listed.passages.filter((p) => p.source === 'reading')).toHaveLength(2);

    // Exhaust budget -> limited.
    const tightBudget = { counters: [{ key: 'c'.repeat(64), maximum: 0, windowSeconds: 3600 }] };
    expect(
      await stub.requestReading({
        actor: EDITOR,
        interviewId: 'int-1',
        expectedGeneration: 2,
        idempotencyKey: 'key_generation_three_limited_03',
        budget: tightBudget,
        now: T0 + 30,
      }),
    ).toEqual({ status: 'limited', retryAfterSeconds: expect.any(Number) });

    await assertCleanReferences();
  });

  it('never retries a 5xx or timeout automatically: settles recovery-required after a single provider call', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-err', [{ i: 'Question?' }, { p: 'Answer text here.' }]);
    const req = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-err',
      expectedGeneration: 0,
      idempotencyKey: 'key_uncertain_500_single_call_1',
      budget: BUDGET,
      now: T0,
    });
    expect(req.status).toBe('accepted');

    const provider = installProviderFixture({ kind: 'status', status: 500 });
    await makeDueNow();
    const env = await dispatchNextRun();
    const delivered = await deliver([env]);
    expect(delivered.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);

    const listed = await stub.listReadings({ actor: EDITOR, interviewId: 'int-err' });
    if (listed.status !== 'readings') throw new Error('expected readings');
    expect(listed.readings).toMatchObject([{ generation: 1, state: 'recovery-required', completedAt: null, execution: null }]);

    // Alarm does not re-dispatch a recovery-required run; only an explicit researcher request starts generation 2.
    await runDurableObjectAlarm(stub);
    expect(queue.messages).toHaveLength(1);

    const retry = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-err',
      expectedGeneration: 1,
      idempotencyKey: 'key_explicit_recovery_gen_two_2',
      budget: BUDGET,
      now: T0 + 50,
    });
    expect(retry).toMatchObject({ status: 'accepted', generation: 2 });
    await assertCleanReferences();
  });
});

describe('6.0 cross-case comparisons, dialects and deletion invariants', () => {
  it.each(['claude', 'openai', 'gemini', 'openrouter'] as const)(
    'runs cross-case comparison over %s dialect, snapshots source passages, counts unrepresented interviews and reports later deletions cleanly',
    async (providerName: AIProviderType) => {
      const stub = workspaceStub();
      const model = PROVIDER_MODELS[providerName].requested;
      // Save revision 2 using this provider for reading and crossCase.
      const savedRev = await stub.saveRevision({
        actor: EDITOR,
        studyId: STUDY,
        expectedRevision: 1,
        idempotencyKey: `save_rev_${providerName}_00000001`,
        protocol: makeProtocol({
          reading: { focus: 'Read for how they decide.', codebook: [CODE, OTHER_CODE], language: 'en' },
          models: {
            interview: { provider: providerName, model },
            reading: { provider: providerName, model },
            crossCase: { provider: providerName, model },
            explore: { provider: providerName, model },
          },
        }),
        now: T0,
      });
      expect(savedRev.status).toBe('saved');

      await seedCleanInterview('int-a', [{ i: 'Q1?' }, { p: 'I drop the status deck quietly.' }], { number: 1 });
      await seedCleanInterview('int-b', [{ i: 'Q1?' }, { p: 'I escalate every slip to my manager.' }], { number: 2 });
      await seedCleanInterview('int-c', [{ i: 'Q1?' }, { p: 'Nothing changed for me.' }], { number: 3 });

      // Empty when no passages exist yet across selected interviews.
      expect(
        await stub.requestCrossCase({
          actor: EDITOR,
          studyId: STUDY,
          interviewIds: ['int-a', 'int-b', 'int-c'],
          idempotencyKey: `cc_empty_${providerName}_00000001`,
          budget: BUDGET,
          now: T0 + 1,
        }),
      ).toEqual({ status: 'empty' });

      // Complete a model reading on int-a, add a person passage on int-b, leave int-c with no passages.
      const readA = await stub.requestReading({
        actor: EDITOR,
        interviewId: 'int-a',
        expectedGeneration: 0,
        idempotencyKey: `read_a_${providerName}_000000001`,
        budget: BUDGET,
        now: T0 + 2,
      });
      expect(readA.status).toBe('accepted');
      installProviderFixture({
        kind: 'success',
        synthesis: {
          summary: 'Drops status deck.',
          passages: [{ turn: 2, quote: 'drop the status deck quietly', codeId: CODE.id, proposedCode: null, reason: 'Quiet drop.' }],
        },
      });
      await makeDueNow();
      await deliver([await dispatchNextRun()]);

      const addedB = await stub.addPassage({
        actor: OWNER,
        interviewId: 'int-b',
        span: { turn: 2, start: 2, end: 35 },
        code: { codeId: OTHER_CODE.id },
        now: T0 + 3,
      });
      expect(addedB.status).toBe('added');

      const ccReq = await stub.requestCrossCase({
        actor: EDITOR,
        studyId: STUDY,
        interviewIds: ['int-a', 'int-b', 'int-c'],
        idempotencyKey: `cc_run_${providerName}_0000000002`,
        budget: BUDGET,
        now: T0 + 4,
      });
      expect(ccReq.status).toBe('accepted');

      const ccProvider = installProviderFixture({
        kind: 'success',
        servedModel: PROVIDER_MODELS[providerName].served,
        synthesis: {
          patterns: [
            {
              heading: 'Quiet dropping vs escalation',
              centralIdea: 'Some drop work silently while others escalate immediately.',
              supporting: ['1.1'],
              challenging: ['2.1', '99.9'],
            },
          ],
          divergences: [
            {
              topic: 'Visibility to manager',
              positions: [
                { description: 'Keeps drops invisible.', passages: ['1.1'] },
                { description: 'Escalates slips.', passages: ['2.1'] },
              ],
            },
          ],
          limitations: ['Interview 3 had no coded passages.'],
        },
      });
      await makeDueNow((ccReq as Extract<typeof ccReq, { status: 'accepted' }>).runId);
      const ccEnv = await dispatchNextRun();
      const ccDelivered = await deliver([ccEnv]);
      expect(ccDelivered.explicitAcks).toHaveLength(1);
      expect(ccProvider.requests).toHaveLength(1);

      // Now change passage 1.1's code to exclude AFTER the comparison ran: the saved comparison keeps its snapshot!
      const readingsA = await stub.listReadings({ actor: EDITOR, interviewId: 'int-a' });
      if (readingsA.status !== 'readings') throw new Error('expected readings');
      const passageA = readingsA.passages[0];
      expect(
        await stub.setDecision({
          actor: EDITOR,
          target: { kind: 'passage', passageId: passageA.id },
          change: { kind: 'set-code', code: { codeId: OTHER_CODE.id } },
          expectedVersion: 0,
          now: T0 + 10,
        }),
      ).toEqual({ status: 'saved', version: 1 });

      const beforeDelete = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
      if (beforeDelete.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
      expect(beforeDelete.readings).toHaveLength(1);
      const view = beforeDelete.readings[0];
      expect(view.deletedInterviews).toBe(0);
      expect(view.execution).toMatchObject({ model: PROVIDER_MODELS[providerName].served });
      expect(view.completedAt).toEqual(expect.any(Number));
      // Snapshot still holds CODE.id even though live decision changed it to OTHER_CODE.id!
      expect(view.passages?.find((p) => p.id === passageA.id)?.code).toEqual({ codeId: CODE.id });
      // Counts: 1 supporting (int-a), 1 challenging (int-b), 1 noPassageCited (int-c); bogus ref 99.9 ignored.
      expect(patternCounts(view.reading.patterns[0], view.sources, [])).toEqual({
        supported: 1,
        challenged: 1,
        noPassageCited: 1,
      });

      // Delete int-a: its reading and passages leave, the comparison stays readable and reports 1 deleted interview!
      expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-a', now: T0 + 20 })).toEqual({ status: 'deleted' });
      const afterDelete = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
      if (afterDelete.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
      expect(afterDelete.readings[0].deletedInterviews).toBe(1);
      expect(afterDelete.readings[0].passages?.map((p) => p.interviewId)).toEqual(['int-b']);
      expect(afterDelete.readings[0].reading.patterns[0].supporting).toEqual([]);
      expect(afterDelete.readings[0].reading.patterns[0].challenging).toHaveLength(1);

      await assertCleanReferences();
    },
  );

  it('fences in-flight claimRun, startRun and settleRun when an interview is deleted mid-run, leaving zero dangling rows', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-pending', [{ i: 'Q?' }, { p: 'Pending answer.' }], { number: 1 });
    await seedCleanInterview('int-started', [{ i: 'Q?' }, { p: 'Started answer.' }], { number: 2 });

    // Seed an exploration answer referencing int-started as well, to verify deleteInterview cleans exploration_answers.sources!
    const answerRecord = {
      id: 'exp-1',
      studyId: STUDY,
      question: 'What happened?',
      scope: {
        studyId: STUDY,
        selection: { interviewIds: ['int-started'] },
        sources: [{ interviewId: 'int-started', studyRevision: 1, contentHash: 'h'.repeat(64) }],
        totalSaved: 2,
        selectedCount: 1,
        excludedCount: 1,
        unknownProfileCount: 0,
        pendingAnalysisCount: 0,
        sourceFingerprint: 'f'.repeat(64),
      },
      createdAt: T0,
      updatedAt: T0,
      status: 'complete',
      requestFingerprint: 'r'.repeat(64),
      result: { answer: 'Summary.', findings: [], limitations: [] },
      execution: { provider: 'claude', requestedModel: 'claude-sonnet-4-6', model: 'claude-sonnet-4-6' },
    };
    await sql(
      `INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
       VALUES ('exp-1', ?, ?, ?, ?, ?, 'complete')`,
      STUDY,
      JSON.stringify(answerRecord),
      'r'.repeat(64),
      T0,
      T0,
    );
    await assertCleanReferences();

    const pendingReq = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-pending',
      expectedGeneration: 0,
      idempotencyKey: 'key_delete_while_pending_000001',
      budget: BUDGET,
      now: T0,
    });
    const startedReq = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-started',
      expectedGeneration: 0,
      idempotencyKey: 'key_delete_while_started_000002',
      budget: BUDGET,
      now: T0,
    });
    if (pendingReq.status !== 'accepted' || startedReq.status !== 'accepted') throw new Error('expected accepted');

    // Claim and start int-started's run, then delete BOTH interviews while consumer is in-flight!
    const claimed = await stub.claimRun({
      runId: startedReq.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_inflight_started_01',
      now: Date.now(),
    });
    expect(claimed.status).toBe('claimed');
    const started = await stub.startRun({
      runId: startedReq.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_inflight_started_01',
      requiredRemainingMs: 1_000,
      now: Date.now(),
    });
    expect(started.status).toBe('started');

    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-pending', now: T0 + 10 })).toEqual({ status: 'deleted' });
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-started', now: T0 + 11 })).toEqual({ status: 'deleted' });
    await assertCleanReferences();

    // Late claimRun on deleted pending run -> cancelled, zero writes.
    expect(
      await stub.claimRun({
        runId: pendingReq.runId,
        recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
        claimNonce: 'nonce_late_pending_claim_1',
        now: Date.now(),
      }),
    ).toEqual({ status: 'cancelled' });

    // Late settleRun on deleted started run -> stale, zero readings or passages written!
    expect(
      await stub.settleRun({
        runId: startedReq.runId,
        recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
        claimNonce: 'nonce_inflight_started_01',
        now: Date.now(),
        outcome: {
          kind: 'reading',
          reading: {
            summary: 'Late reading that must be discarded.',
            passages: [{ source: 'reading', span: { turn: 2, start: 0, end: 7 }, text: 'Started', code: null, modelReason: 'Late.' }],
          },
          execution: { release: '6.0.0', model: 'claude-sonnet-4-6', routedProvider: null },
        },
      }),
    ).toEqual({ status: 'stale' });

    expect(await count('readings')).toBe(0);
    expect(await count('passages')).toBe(0);
    expect(await count('exploration_answers')).toBe(0);
    expect(targetKey({ kind: 'interview', interviewId: 'int-started' })).toBe('["interview","int-started"]');
    await assertCleanReferences();
  });
});
