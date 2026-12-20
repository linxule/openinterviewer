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
  GATEWAY_ENV,
  installProviderFixture,
  PROVIDER_MODELS,
  type QueueCapture,
} from './jobFixtures';
import { resolveProviderRoute } from '../../src/lib/providers/endpoint';
import {
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
} from '../../src/lib/protocol/slices';
import { CODE, OTHER_CODE, STUDY, seedInterview, seedWorkspace } from './marksFixtures';
import { EDITOR, OWNER, READER, ROOT, asPerson } from './peopleFixtures';
import { createDurableWorkspaceMethods, createDurableWorkspaceStore } from '../../src/lib/storage/durableObject';
import { askWholeTranscripts, generateFollowupFromComparison, listTranscriptQuestions } from '../../src/lib/reading/studyActions';
import {
  buildExportV2Readme,
  buildStudyExportContext,
  buildStudyMetadataObject,
  projectExportInterview,
  readingsV2CsvHeader,
  readingsV2CsvRows,
} from '../../src/lib/export/v6';
import { readStudyExport } from '../../src/lib/mcp/export';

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
        model: { provider: 'gemini', model: 'gemini-4-carbon' },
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

  it('deduplicates an active reading across unrelated study edits, and returns state-changed when the analysis protocol or research question changed', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-spec-1', [
      { i: 'How did the handover go?' },
      { p: 'We kept a paper checklist beside the phone.' },
    ]);

    const started = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-spec-1',
      expectedGeneration: 0,
      idempotencyKey: 'spec_active_reading_start_001',
      budget: BUDGET,
      now: T0,
    });
    expect(started).toEqual({ status: 'accepted', runId: expect.any(String), generation: 1 });
    if (started.status !== 'accepted') throw new Error('expected accepted');

    // Renaming the study advances study.revision to 2 without changing AnalysisProtocolSlice or researchQuestion -> still deduplicates as existing.
    const rev1 = await stub.readStudy({ actor: OWNER, studyId: STUDY });
    if (rev1.status !== 'found') throw new Error(rev1.status);
    const rev1Framing = {
      name: rev1.current.protocol.name,
      ...(rev1.current.protocol.ground ? { ground: rev1.current.protocol.ground } : {}),
      researchQuestion: rev1.current.protocol.researchQuestion,
      description: rev1.current.protocol.description,
      topicAreas: [...rev1.current.protocol.topicAreas],
    };
    const renamed = await stub.saveStudyFraming({
      actor: OWNER,
      studyId: STUDY,
      base: rev1Framing,
      framing: { ...rev1Framing, name: 'Renamed While Reading Active' },
      idempotencyKey: 'spec_rename_study_key_000001',
      now: T0 + 1,
    });
    expect(renamed).toMatchObject({ status: 'saved', revision: 2 });

    expect(
      await stub.requestReading({
        actor: OWNER,
        interviewId: 'int-spec-1',
        expectedGeneration: 0,
        idempotencyKey: 'spec_after_rename_dedup_00001',
        budget: BUDGET,
        now: T0 + 2,
      }),
    ).toEqual({ status: 'existing', runId: started.runId, generation: 1 });

    // Adding a code advances study.revision to 3 and changes AnalysisProtocolSlice -> active run no longer matches current spec!
    expect(
      await stub.addCode({
        actor: EDITOR,
        studyId: STUDY,
        label: 'Paper checklist',
        definition: 'Physical fallback artifact.',
        now: T0 + 3,
      }),
    ).toMatchObject({ status: 'added', revision: 3 });

    const staleActive = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-spec-1',
      expectedGeneration: 0,
      idempotencyKey: 'spec_after_code_change_key_01',
      budget: BUDGET,
      now: T0 + 4,
    });
    expect(staleActive).toEqual({ status: 'state-changed' });

    // Also returns state-changed when expectedGeneration === active.generation (1) while spec differs, without consuming the idempotency key.
    expect(
      await stub.requestReading({
        actor: EDITOR,
        interviewId: 'int-spec-1',
        expectedGeneration: 1,
        idempotencyKey: 'spec_after_code_change_gen1_1',
        budget: BUDGET,
        now: T0 + 5,
      }),
    ).toEqual({ status: 'state-changed' });

    // Once generation 1 completes, the unconsumed key cleanly starts generation 2 on revision 3.
    installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'First reading on rev 1.',
        passages: [{ turn: 2, quote: 'paper checklist', codeId: CODE.id, proposedCode: null, reason: 'Artifact.' }],
      },
    });
    await makeDueNow(started.runId);
    await deliver([await dispatchNextRun()]);

    const gen2 = await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-spec-1',
      expectedGeneration: 1,
      idempotencyKey: 'spec_after_code_change_gen1_1',
      budget: BUDGET,
      now: T0 + 10,
    });
    expect(gen2).toEqual({ status: 'accepted', runId: expect.any(String), generation: 2 });
    if (gen2.status !== 'accepted') throw new Error('expected accepted');

    // Changing researchQuestion while generation 2 is active also refuses deduplication as state-changed.
    const rev3 = await stub.readStudy({ actor: OWNER, studyId: STUDY });
    if (rev3.status !== 'found') throw new Error(rev3.status);
    const rev3Framing = {
      name: rev3.current.protocol.name,
      ...(rev3.current.protocol.ground ? { ground: rev3.current.protocol.ground } : {}),
      researchQuestion: rev3.current.protocol.researchQuestion,
      description: rev3.current.protocol.description,
      topicAreas: [...rev3.current.protocol.topicAreas],
    };
    expect(
      await stub.saveStudyFraming({
        actor: OWNER,
        studyId: STUDY,
        base: rev3Framing,
        framing: { ...rev3Framing, researchQuestion: 'How do paper checklists shape phone handovers?' },
        idempotencyKey: 'spec_rq_change_while_gen2_001',
        now: T0 + 11,
      }),
    ).toMatchObject({ status: 'saved', revision: 4 });

    expect(
      await stub.requestReading({
        actor: EDITOR,
        interviewId: 'int-spec-1',
        expectedGeneration: 1,
        idempotencyKey: 'spec_rq_change_request_000001',
        budget: BUDGET,
        now: T0 + 12,
      }),
    ).toEqual({ status: 'state-changed' });

    await assertCleanReferences();
  });

  it('honors an explicit reading model in model_json and RunInput model, refuses mismatched active models as state-changed without receipts, and returns model on listReadings', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-mm-1', [{ i: 'What changed?' }, { p: 'We changed the handoff sheet.' }], { number: 1 });
    const modelA = { provider: 'openai', model: 'gpt-6.1-sol' } as const;
    const modelB = { provider: 'claude', model: 'claude-sonnet-5' } as const;

    const windowsBefore = await count('budget_windows');
    for (const [idx, badModel] of [
      { provider: 'not-a-provider', model: 'x' },
      { provider: 'openai', model: '' },
      { provider: 'openrouter', model: 'missing-vendor-slash' },
      null,
    ].entries()) {
      expect(await stub.requestReading({
        actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 0, model: badModel as never,
        idempotencyKey: `mm_bad_model_key_${idx}_000001`, budget: BUDGET, now: T0 + idx,
      })).toEqual({ status: 'invalid' });
    }
    expect(await count('budget_windows')).toBe(windowsBefore);
    expect(await count('analysis_runs')).toBe(0);

    const req1 = await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 0, model: modelA,
      idempotencyKey: 'mm_read_model_a_key_000001', budget: BUDGET, now: T0 + 10,
    });
    expect(req1).toMatchObject({ status: 'accepted', generation: 1 });
    if (req1.status !== 'accepted') throw new Error('expected accepted');
    expect(await sql<{ fingerprint: string }>(
      `SELECT fingerprint FROM idempotency_receipts WHERE operation_family = 'reading-request' AND target_id = 'int-mm-1'`,
    )).toEqual([{ fingerprint: `0:${modelA.provider}:${modelA.model}` }]);

    // Replay of the exact model-keyed fingerprint returns accepted.
    expect(await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 0, model: modelA,
      idempotencyKey: 'mm_read_model_a_key_000001', budget: BUDGET, now: T0 + 11,
    })).toEqual(req1);
    // The same key with a different fingerprint (omitted model -> legacy String(generation)) is refused by the receipt.
    expect(await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 0,
      idempotencyKey: 'mm_read_model_a_key_000001', budget: BUDGET, now: T0 + 11,
    })).toEqual({ status: 'invalid' });

    // Active run with modelA: same model -> existing; different modelB -> state-changed and NO conflicting receipt.
    expect(await stub.requestReading({
      actor: OWNER, interviewId: 'int-mm-1', expectedGeneration: 0, model: modelA,
      idempotencyKey: 'mm_read_model_a_other_key_01', budget: BUDGET, now: T0 + 12,
    })).toEqual({ status: 'existing', runId: req1.runId, generation: 1 });
    expect(await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 1, model: modelB,
      idempotencyKey: 'mm_read_model_b_conflict_01', budget: BUDGET, now: T0 + 13,
    })).toEqual({ status: 'state-changed' });
    expect(await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 1, model: modelA,
      idempotencyKey: 'mm_read_model_b_conflict_01', budget: BUDGET, now: T0 + 14,
    })).toEqual({ status: 'existing', runId: req1.runId, generation: 1 });

    // Completing generation 1 calls the provider with modelA (buildRunInput overlay from model_json).
    const provA = installProviderFixture({
      kind: 'success',
      servedModel: 'gpt-6.1-sol-served',
      synthesis: {
        summary: 'Summary A',
        passages: [{ turn: 2, quote: 'changed the handoff', codeId: CODE.id, proposedCode: null, reason: 'From A.' }],
      },
    });
    await makeDueNow(req1.runId);
    await deliver([await dispatchNextRun()]);
    expect(provA.requests).toHaveLength(1);
    expect(provA.requests[0].body).toMatchObject({ model: modelA.model });

    const req2 = await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 1, model: modelB,
      idempotencyKey: 'mm_read_model_b_key_000002', budget: BUDGET, now: T0 + 20,
    });
    expect(req2).toMatchObject({ status: 'accepted', generation: 2 });
    if (req2.status !== 'accepted') throw new Error('expected generation 2 accepted');
    const provB = installProviderFixture({
      kind: 'success',
      servedModel: 'claude-sonnet-5-served',
      synthesis: {
        summary: 'Summary B',
        passages: [{ turn: 2, quote: 'handoff sheet', codeId: OTHER_CODE.id, proposedCode: null, reason: 'From B.' }],
      },
    });
    await makeDueNow(req2.runId);
    await deliver([await dispatchNextRun()]);
    expect(provB.requests).toHaveLength(1);
    expect(JSON.stringify(provB.requests[0].body)).toContain(modelB.model);

    const listed = await stub.listReadings({ actor: EDITOR, interviewId: 'int-mm-1' });
    if (listed.status !== 'readings') throw new Error('expected readings');
    expect(listed.readings.map((row) => ({ generation: row.generation, model: row.model, state: row.state }))).toEqual([
      { generation: 1, model: modelA, state: 'complete' },
      { generation: 2, model: modelB, state: 'complete' },
    ]);

    // Legacy omitted-model request keeps legacy fingerprint String(expectedGeneration).
    const legacyReq = await stub.requestReading({
      actor: EDITOR, interviewId: 'int-mm-1', expectedGeneration: 2,
      idempotencyKey: 'mm_read_legacy_model_key_03', budget: BUDGET, now: T0 + 30,
    });
    expect(legacyReq).toMatchObject({ status: 'accepted', generation: 3 });
    expect(await sql<{ fingerprint: string }>(
      `SELECT fingerprint FROM idempotency_receipts WHERE operation_family = 'reading-request' AND key_digest LIKE ?`,
      '%mm_read_legacy_model_key_03',
    )).toEqual([{ fingerprint: '2' }]);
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

  it('cancels claimed and started cross-case comparisons when a source interview is deleted so deleted words are neither sent nor attached', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-cc-1', [{ i: 'Q?' }, { p: 'Sensitive participant words.' }], { number: 1 });
    await seedCleanInterview('int-cc-2', [{ i: 'Q?' }, { p: 'Second participant words.' }], { number: 2 });
    await stub.addPassage({ actor: OWNER, interviewId: 'int-cc-1', span: { turn: 2, start: 0, end: 28 }, code: { codeId: CODE.id }, now: T0 });
    await stub.addPassage({ actor: OWNER, interviewId: 'int-cc-2', span: { turn: 2, start: 0, end: 25 }, code: { codeId: CODE.id }, now: T0 });

    const claimedReq = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cc-1'],
      idempotencyKey: 'cc_delete_claimed_00000001',
      budget: BUDGET,
      now: T0 + 1,
    });
    expect(claimedReq.status).toBe('accepted');
    if (claimedReq.status !== 'accepted') return;

    const claimed = await stub.claimRun({
      runId: claimedReq.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_cc_claimed_0000001',
      now: Date.now(),
    });
    expect(claimed.status).toBe('claimed');

    // Delete the sole source interview after claimRun, before startRun: startRun must refuse!
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-cc-1', now: T0 + 2 })).toEqual({ status: 'deleted' });
    expect(
      await stub.startRun({
        runId: claimedReq.runId,
        recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
        claimNonce: 'nonce_cc_claimed_0000001',
        requiredRemainingMs: 1_000,
        now: Date.now(),
      }),
    ).toEqual({ status: 'stale' });

    // Now test deleting a source interview while a cross-case comparison is already started: settleRun must refuse!
    const startedReq = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cc-2'],
      idempotencyKey: 'cc_delete_started_00000002',
      budget: BUDGET,
      now: T0 + 3,
    });
    expect(startedReq.status).toBe('accepted');
    if (startedReq.status !== 'accepted') return;

    await stub.claimRun({
      runId: startedReq.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_cc_started_0000002',
      now: Date.now(),
    });
    expect(
      await stub.startRun({
        runId: startedReq.runId,
        recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
        claimNonce: 'nonce_cc_started_0000002',
        requiredRemainingMs: 1_000,
        now: Date.now(),
      }),
    ).toMatchObject({ status: 'started' });

    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-cc-2', now: T0 + 4 })).toEqual({ status: 'deleted' });
    expect(
      await stub.settleRun({
        runId: startedReq.runId,
        recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
        claimNonce: 'nonce_cc_started_0000002',
        now: Date.now(),
        outcome: {
          kind: 'crossCase',
          reading: {
            patterns: [{ id: '1', heading: 'Ghost pattern', centralIdea: 'From deleted interview.', supporting: [], challenging: [] }],
            divergences: [],
            limitations: [],
          },
          execution: { release: '6.0.0', model: 'claude-sonnet-4-6', routedProvider: null },
        },
      }),
    ).toEqual({ status: 'stale' });
    expect(await count('cross_case_readings')).toBe(0);
    await assertCleanReferences();
  });

  it('reuses an active cross-case comparison only for an identical frozen input and returns busy without consuming a disjoint cohort key', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-cohort-a', [{ i: 'Q?' }, { p: 'Cohort A words.' }], { number: 1 });
    await seedCleanInterview('int-cohort-b', [{ i: 'Q?' }, { p: 'Cohort B words.' }], { number: 2 });
    expect(await stub.addPassage({ actor: OWNER, interviewId: 'int-cohort-a', span: { turn: 2, start: 0, end: 15 }, code: { codeId: CODE.id }, now: T0 })).toMatchObject({ status: 'added' });
    expect(await stub.addPassage({ actor: OWNER, interviewId: 'int-cohort-b', span: { turn: 2, start: 0, end: 15 }, code: { codeId: CODE.id }, now: T0 })).toMatchObject({ status: 'added' });

    const reqA = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cohort-a'],
      idempotencyKey: 'cc_cohort_a_key_000000001',
      budget: BUDGET,
      now: T0 + 1,
    });
    expect(reqA.status).toBe('accepted');
    if (reqA.status !== 'accepted') return;

    // Identical cohort + frozen passages with a new key reuses the active run.
    const sameCohort = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cohort-a'],
      idempotencyKey: 'cc_cohort_a_dup_000000002',
      budget: BUDGET,
      now: T0 + 2,
    });
    expect(sameCohort).toEqual({ status: 'existing', runId: reqA.runId });

    // Disjoint cohort B while A is pending returns busy and does NOT consume B's key!
    const reqBWhileBusy = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cohort-b'],
      idempotencyKey: 'cc_cohort_b_key_000000003',
      budget: BUDGET,
      now: T0 + 3,
    });
    expect(reqBWhileBusy).toEqual({ status: 'busy' });

    // Complete A, then replay B with the exact same key: B now starts its own run!
    installProviderFixture({
      kind: 'success',
      synthesis: { patterns: [], divergences: [], limitations: [] },
    });
    await makeDueNow(reqA.runId);
    await deliver([await dispatchNextRun()]);

    const reqBAfter = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-cohort-b'],
      idempotencyKey: 'cc_cohort_b_key_000000003',
      budget: BUDGET,
      now: T0 + 10,
    });
    expect(reqBAfter.status).toBe('accepted');
    if (reqBAfter.status === 'accepted') {
      expect(reqBAfter.runId).not.toBe(reqA.runId);
    }
    await assertCleanReferences();
  });

  it('lenses cross-case by readingModel, carries set-code and person passages, and refuses unread-by-model before charging budget', async () => {
    const stub = workspaceStub();
    const lensA = { provider: 'openai', model: 'gpt-6.1-sol' } as const;
    const lensB = { provider: 'claude', model: 'claude-sonnet-5' } as const;
    await seedCleanInterview('int-lens-a', [{ i: 'Q A?' }, { p: 'Alpha lens words appear here.' }], { number: 1 });
    await seedCleanInterview('int-lens-b', [{ i: 'Q B?' }, { p: 'Beta lens words differ here.' }], { number: 2 });

    let seq = 0;
    const runModelReading = async (interviewId: string, expectedGeneration: number, model: typeof lensA | typeof lensB, quote: string) => {
      seq += 1;
      const req = await stub.requestReading({
        actor: EDITOR, interviewId, expectedGeneration, model,
        idempotencyKey: `lens_reading_key_${String(seq).padStart(4, '0')}`, budget: BUDGET, now: T0 + seq,
      });
      if (req.status !== 'accepted') throw new Error(`expected reading accepted, got ${req.status}`);
      installProviderFixture({
        kind: 'success',
        servedModel: `${model.model}-served`,
        synthesis: { summary: `Read by ${model.model}`, passages: [{ turn: 2, quote, codeId: CODE.id, proposedCode: null, reason: 'Lens.' }] },
      });
      await makeDueNow(req.runId);
      const delivered = await deliver([await dispatchNextRun()]);
      expect(delivered.explicitAcks).toHaveLength(1);
    };
    const completeCrossCaseDirectly = async (runId: string, nonce: string, supportsGroups?: true) => {
      const claimed = await stub.claimRun({
        runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, now: Date.now(),
        ...(supportsGroups ? { supportsGroups } : {}),
      });
      expect(claimed.status).toBe('claimed');
      expect(await stub.startRun({
        runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, requiredRemainingMs: 1_000, now: Date.now(),
      })).toMatchObject({ status: 'started' });
      expect(await stub.settleRun({
        runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, now: Date.now(),
        outcome: {
          kind: 'crossCase',
          reading: { patterns: [], divergences: [], limitations: [] },
          execution: { release: '6.5.0-test', model: 'served-cross', routedProvider: null },
        },
      })).toMatchObject({ status: 'written' });
    };

    await runModelReading('int-lens-a', 0, lensA, 'Alpha lens words');
    await runModelReading('int-lens-a', 1, lensB, 'words appear here');
    await runModelReading('int-lens-b', 0, lensA, 'Beta lens words');

    const listA = await stub.listReadings({ actor: EDITOR, interviewId: 'int-lens-a' });
    const listB = await stub.listReadings({ actor: EDITOR, interviewId: 'int-lens-b' });
    if (listA.status !== 'readings' || listB.status !== 'readings') throw new Error('expected readings');
    const aByLensA = listA.readings.find((r) => r.generation === 1)?.id;
    const aByLensB = listA.readings.find((r) => r.generation === 2)?.id;
    const bModelPassage = listB.passages.find((p) => p.source === 'reading');
    if (!aByLensA || !aByLensB || !bModelPassage) throw new Error('missing reading passages');

    // Unread-by-model guard: int-lens-b has no lensB reading and no human/kept passages -> unread-by-model before budget.
    const windowsBefore = await count('budget_windows');
    const runsBefore = await count('analysis_runs');
    expect(await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: ['int-lens-b'], readingModel: lensB,
      idempotencyKey: 'lens_unread_cc_key_00000001', budget: BUDGET, now: T0 + 50,
    })).toEqual({ status: 'unread-by-model', interviewIds: ['int-lens-b'] });
    expect(await count('budget_windows')).toBe(windowsBefore);
    expect(await count('analysis_runs')).toBe(runsBefore);

    // Keeping one of int-lens-b's lensA passages via set-code carries it into lensB's effective passages.
    const addedStudyCode = await stub.addCode({
      actor: OWNER, studyId: STUDY, label: 'Recoded handoff', definition: 'Kept under a new code.', now: T0 + 50,
    });
    if (addedStudyCode.status !== 'added') throw new Error('expected code added');
    const recodeId = addedStudyCode.code.id;
    expect(await stub.setDecision({
      actor: EDITOR,
      target: { kind: 'passage', passageId: bModelPassage.id },
      change: { kind: 'set-code', code: { codeId: recodeId } },
      expectedVersion: 0,
      now: T0 + 51,
    })).toEqual({ status: 'saved', version: 1 });

    const carriedReq = await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: ['int-lens-b'], readingModel: lensB,
      idempotencyKey: 'lens_carried_cc_key_0000001', budget: BUDGET, now: T0 + 52,
    });
    expect(carriedReq).toMatchObject({ status: 'accepted' });
    if (carriedReq.status !== 'accepted') throw new Error('expected carried accepted');
    expect(await sql('SELECT passage_id, code_id FROM run_sources WHERE run_id = ? ORDER BY ord', carriedReq.runId))
      .toEqual([{ passage_id: bModelPassage.id, code_id: recodeId }]);
    const carriedModel = await sql<{ model_json: string }>('SELECT model_json FROM analysis_runs WHERE id = ?', carriedReq.runId);
    expect(JSON.parse(carriedModel[0].model_json)).toMatchObject({ readingModel: lensB, model: 'gemini-4-carbon' });

    // A readingModel-only run has no groups, so claimRun without supportsGroups still claims it.
    await completeCrossCaseDirectly(carriedReq.runId, 'nonce_lens_carried_0001');

    // Lens on int-lens-a selects only that model's reading passages (pA from lensA vs lensB).
    const lensACc = await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: ['int-lens-a'], readingModel: lensA,
      idempotencyKey: 'lens_pin_cc_key_a_00000001', budget: BUDGET, now: T0 + 60,
    });
    if (lensACc.status !== 'accepted') throw new Error('expected lensA cross-case accepted');
    const sourceRows = await sql<{ passage_id: string | null }>(
      'SELECT passage_id FROM run_sources WHERE run_id = ? ORDER BY ord', lensACc.runId,
    );
    const expectedAIds = listA.passages
      .filter((p) => p.source === 'reading' && p.readingId === aByLensA)
      .map((p) => p.id);
    expect(sourceRows.map((row) => row.passage_id)).toEqual(expectedAIds);
    expect(sourceRows.map((row) => row.passage_id)).not.toContain(
      listA.passages.find((p) => p.source === 'reading' && p.readingId === aByLensB)?.id,
    );
    await completeCrossCaseDirectly(lensACc.runId, 'nonce_lens_pin_a_000001');
    await assertCleanReferences();
  });

  it('stores grouped cross-case groups as ordinals, guards claimRun supportsGroups and active sameInput, and reconstructs surviving groups after deletion', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-grp-1', [{ i: 'Q1?' }, { p: 'Group one participant words here.' }], { number: 1 });
    await seedCleanInterview('int-grp-2', [{ i: 'Q2?' }, { p: 'Group two participant words here.' }], { number: 2 });
    await seedCleanInterview('int-grp-3', [{ i: 'Q3?' }, { p: 'Group three participant words here.' }], { number: 3 });
    await seedCleanInterview('int-grp-4', [{ i: 'Q4?' }, { p: 'Group four participant words here.' }], { number: 4 });

    for (const [id, span] of [
      ['int-grp-1', { turn: 2, start: 0, end: 10 }],
      ['int-grp-3', { turn: 2, start: 0, end: 10 }],
      ['int-grp-2', { turn: 2, start: 0, end: 10 }],
      ['int-grp-2', { turn: 2, start: 12, end: 20 }],
      ['int-grp-4', { turn: 2, start: 0, end: 10 }],
    ] as const) {
      expect(await stub.addPassage({ actor: OWNER, interviewId: id, span, code: { codeId: CODE.id }, now: T0 })).toMatchObject({ status: 'added' });
    }

    // Validation: groups must partition wantedIds; invalid model/readingModel rejected before budget.
    const windowsBefore = await count('budget_windows');
    const groups = [
      { id: 'grp-b', label: 'Group B', interviewIds: ['int-grp-3', 'int-grp-1'] },
      { id: 'grp-a', label: 'Group A', interviewIds: ['int-grp-2', 'int-grp-4'] },
    ];
    const allIds = ['int-grp-1', 'int-grp-2', 'int-grp-3', 'int-grp-4'];
    const ccModel = { provider: 'openai', model: 'gpt-6.1-sol' } as const;
    const lens = { provider: 'claude', model: 'claude-sonnet-5' } as const;
    expect(await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: allIds, groups: [groups[0]],
      idempotencyKey: 'grp_invalid_one_group_key_1', budget: BUDGET, now: T0 + 1,
    })).toEqual({ status: 'invalid' });
    expect(await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: allIds,
      groups: [groups[0], { id: 'grp-x', label: 'Extra', interviewIds: ['int-grp-1'] }],
      idempotencyKey: 'grp_invalid_not_disjoint_2', budget: BUDGET, now: T0 + 2,
    })).toEqual({ status: 'invalid' });
    expect(await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: allIds, model: { provider: 'openrouter', model: 'bad' },
      idempotencyKey: 'grp_invalid_model_key_00003', budget: BUDGET, now: T0 + 3,
    })).toEqual({ status: 'invalid' });
    expect(await count('budget_windows')).toBe(windowsBefore);

    // readingModel is explicit (lens): every interview is unread by lens but holds person passages -> allowed.
    const req = await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: allIds, groups, model: ccModel, readingModel: lens,
      idempotencyKey: 'grp_cc_valid_groups_key_0001', budget: BUDGET, now: T0 + 10,
    });
    expect(req).toMatchObject({ status: 'accepted' });
    if (req.status !== 'accepted') throw new Error('expected grouped cross-case accepted');
    const runId = req.runId;

    // Group order in run_sources: grp-b (int-grp-1 then int-grp-3), then grp-a (int-grp-2 twice then int-grp-4).
    const orderedSources = await sql<{ ord: number; interview_id: string }>(
      'SELECT ord, interview_id FROM run_sources WHERE run_id = ? ORDER BY ord', runId,
    );
    expect(orderedSources.map((row) => [row.ord, row.interview_id])).toEqual([
      [0, 'int-grp-1'],
      [1, 'int-grp-3'],
      [2, 'int-grp-2'],
      [3, 'int-grp-2'],
      [4, 'int-grp-4'],
    ]);

    const storedModelJsonRows = await sql<{ model_json: string }>('SELECT model_json FROM analysis_runs WHERE id = ?', runId);
    const modelJson = storedModelJsonRows[0].model_json;
    expect(JSON.parse(modelJson)).toMatchObject({
      provider: ccModel.provider,
      model: ccModel.model,
      sourceInterviews: 4,
      deletedInterviews: 0,
      readingModel: lens,
      groups: [
        { id: 'grp-b', label: 'Group B', firstOrd: 0, originalCount: 2 },
        { id: 'grp-a', label: 'Group A', firstOrd: 2, originalCount: 2 },
      ],
    });
    // Zero interview ids stored inside model_json.
    expect(modelJson).not.toContain('int-grp-');

    // Active run status exposes model, readingModel and group summaries (id/label/originalCount, no interviewIds).
    const during = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    if (during.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(during.runs).toEqual([
      {
        runId,
        specRevision: 1,
        state: 'pending',
        allocatedAt: expect.any(Number),
        model: ccModel,
        readingModel: lens,
        groups: [
          { id: 'grp-b', label: 'Group B', originalCount: 2 },
          { id: 'grp-a', label: 'Group A', originalCount: 2 },
        ],
      },
    ]);

    // Old consumer without supportsGroups is refused with unavailable BEFORE any lease is granted.
    expect(await stub.claimRun({
      runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: 'nonce_old_grouped_cc_0001', now: Date.now(),
    })).toEqual({ status: 'unavailable' });
    expect(await sql('SELECT state, claim_nonce FROM analysis_runs WHERE id = ?', runId)).toEqual([
      { state: 'pending', claim_nonce: null },
    ]);

    // sameInput compares effective model, readingModel and storedGroups: mismatches return busy and charge nothing.
    const windowsBeforeBusy = await count('budget_windows');
    const baseActiveReq = {
      actor: EDITOR, studyId: STUDY, interviewIds: allIds, groups, readingModel: lens, budget: BUDGET,
    };
    expect(await stub.requestCrossCase({
      ...baseActiveReq, model: ccModel, idempotencyKey: 'grp_cc_same_input_key_00001', now: T0 + 11,
    })).toEqual({ status: 'existing', runId });
    expect(await stub.requestCrossCase({
      ...baseActiveReq, model: { provider: 'openai', model: 'gpt-6.1-mini' },
      idempotencyKey: 'grp_cc_diff_model_key_000001', now: T0 + 12,
    })).toEqual({ status: 'busy' });
    expect(await stub.requestCrossCase({
      actor: EDITOR, studyId: STUDY, interviewIds: allIds, groups, model: ccModel,
      idempotencyKey: 'grp_cc_no_lens_key_00000001', budget: BUDGET, now: T0 + 13,
    })).toEqual({ status: 'busy' });
    expect(await stub.requestCrossCase({
      ...baseActiveReq, groups: [groups[1], groups[0]], model: ccModel,
      idempotencyKey: 'grp_cc_swapped_groups_00001', now: T0 + 14,
    })).toEqual({ status: 'busy' });
    expect(await count('budget_windows')).toBe(windowsBeforeBusy);

    // supportsGroups: true claims and projects groups + interviewNumbers in group order, plus RunInput model/lens.
    const nonce = 'nonce_new_grouped_cc_00001';
    const claimed = await stub.claimRun({
      runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, supportsGroups: true, now: Date.now(),
    });
    expect(claimed.status).toBe('claimed');
    if (claimed.status !== 'claimed' || claimed.input.kind !== 'crossCase') throw new Error('expected crossCase RunInput');
    expect(claimed.input.groups).toEqual([
      { id: 'grp-b', label: 'Group B', interviewNumbers: [1, 3] },
      { id: 'grp-a', label: 'Group A', interviewNumbers: [2, 4] },
    ]);
    expect(claimed.input.interviews.map((entry) => entry.number)).toEqual([1, 3, 2, 4]);
    expect(claimed.input.readingModel).toEqual(lens);
    expect(claimed.input.protocol.models.crossCase).toEqual(ccModel);

    expect(await stub.startRun({
      runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, requiredRemainingMs: 1_000, now: Date.now(),
    })).toMatchObject({ status: 'started' });
    expect(await stub.settleRun({
      runId, recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH, claimNonce: nonce, now: Date.now(),
      outcome: {
        kind: 'crossCase',
        reading: { patterns: [], divergences: [], limitations: [] },
        execution: { release: '6.5.0-test', model: 'gpt-6.1-sol-served', routedProvider: null },
      },
    })).toMatchObject({ status: 'written' });

    const completed = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    if (completed.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(completed.runs).toEqual([]);
    expect(completed.readings[0].groups).toEqual([
      { id: 'grp-b', label: 'Group B', interviewIds: ['int-grp-1', 'int-grp-3'], originalCount: 2 },
      { id: 'grp-a', label: 'Group A', interviewIds: ['int-grp-2', 'int-grp-4'], originalCount: 2 },
    ]);
    expect(completed.readings[0].model).toEqual(ccModel);
    expect(completed.readings[0].readingModel).toEqual(lens);

    // Callers without v8: true fail closed on a study holding groups/readingModel in analysis_runs.model_json.
    expect(await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true })).toEqual({ status: 'unavailable' });
    expect(await stub.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10, paged: true, v7: true }))
      .toEqual({ status: 'unavailable' });

    // Delete the first interview of each group: remaining s.ord values are 1 (int-grp-3) and 4 (int-grp-4),
    // which still land in grp-b [0, 2) and grp-a [2, ...) via firstOrd rather than positional index.
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-grp-1', now: T0 + 100 })).toEqual({ status: 'deleted' });
    expect(await stub.deleteInterview({ actor: EDITOR, interviewId: 'int-grp-2', now: T0 + 101 })).toEqual({ status: 'deleted' });

    const afterDelete = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    if (afterDelete.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(afterDelete.readings[0].groups).toEqual([
      { id: 'grp-b', label: 'Group B', interviewIds: ['int-grp-3'], originalCount: 2 },
      { id: 'grp-a', label: 'Group A', interviewIds: ['int-grp-4'], originalCount: 2 },
    ]);
    expect(afterDelete.readings[0].deletedInterviews).toBe(2);

    const exportedStudy = await stub.readExportStudy({ actor: READER, studyId: STUDY, paged: true, v7: true, v8: true });
    if (exportedStudy.status !== 'found') throw new Error('expected v8 found export');
    expect(exportedStudy.crossCase[0].groups).toEqual(afterDelete.readings[0].groups);
    expect(exportedStudy.crossCase[0].model).toEqual(ccModel);
    expect(exportedStudy.crossCase[0].readingModel).toEqual(lens);
    await assertCleanReferences();
  });

  it('reserves, completes and reloads Ask answers on a native 6.0 study and preserves sample fixture fences on deleteInterview', async () => {
    const settings = {
      namespace: testEnv.WORKSPACE_STORE,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '' as const,
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    };
    const methods = createDurableWorkspaceMethods(settings);
    const store = createDurableWorkspaceStore(settings);

    await seedCleanInterview('int-ask-1', [{ i: 'What broke?' }, { p: 'The handoff broke every Tuesday.' }], { number: 1 });
    installProviderFixture({
      kind: 'success',
      synthesis: {
        answer: 'Tuesday handoffs broke.',
        findings: [],
        limitations: ['Single interview.'],
      },
    });

    const route = resolveProviderRoute({ ...testEnv, ...GATEWAY_ENV });
    if (!route.ok) throw new Error('expected valid route');
    const asked = await askWholeTranscripts({
      actor: EDITOR,
      studyId: STUDY,
      question: 'What broke during the week?',
      idempotencyKey: 'ask_native_v6_key_00000001',
      methods,
      notebook: store.exploration(EDITOR),
      receiptSecret: settings.rateLimitSalt,
      keys: {
        anthropicApiKey: 'sk-ant-synthetic',
        openaiApiKey: 'sk-oai-synthetic',
        geminiApiKey: 'sk-gem-synthetic',
        openrouterApiKey: 'sk-or-synthetic',
        route: route.route,
      },
      chargeBudget: async () => ({ status: 'admitted' }),
    });
    expect(asked).toMatchObject({
      status: 'answered',
      answer: { status: 'complete', result: { answer: 'Tuesday handoffs broke.' } },
    });

    const listed = await listTranscriptQuestions({
      actor: READER,
      studyId: STUDY,
      methods,
      notebook: store.exploration(READER),
    });
    expect(listed).toMatchObject({
      status: 'answers',
      answers: [{ question: 'What broke during the week?', status: 'complete' }],
    });

    // Seed sample study, delete one sample fixture interview, clear sample study, and re-seed immediately!
    const seeded = await methods.seedSampleStudy({ actor: ROOT, now: T0 + 20 });
    expect(seeded.status).toBe('seeded');
    if (seeded.status !== 'seeded') throw new Error('expected seeded sample study');
    const sampleList = await methods.listInterviews({ actor: ROOT, studyId: seeded.studyId });
    expect(sampleList.status).toBe('interviews');
    if (sampleList.status !== 'interviews') throw new Error('expected sample interviews');
    expect(
      await methods.deleteInterview({ actor: ROOT, interviewId: sampleList.interviews[0].id, now: T0 + 21 }),
    ).toEqual({ status: 'deleted' });
    expect(await methods.clearSampleStudy({ actor: ROOT, now: T0 + 22 })).toEqual({ status: 'cleared' });
    expect(await methods.seedSampleStudy({ actor: ROOT, now: T0 + 23 })).toMatchObject({ status: 'seeded' });
    await assertCleanReferences();
  });

  it('drafts a follow-up study from the researcher-edited finding and replays idempotently without a second charge or provider call', async () => {
    const settings = {
      namespace: testEnv.WORKSPACE_STORE,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '' as const,
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    };
    const methods = createDurableWorkspaceMethods(settings);
    const store = createDurableWorkspaceStore(settings);
    const stub = workspaceStub();
    const route = resolveProviderRoute({ ...testEnv, ...GATEWAY_ENV });
    if (!route.ok) throw new Error('expected valid route');
    const keys = {
      anthropicApiKey: 'sk-ant-synthetic',
      openaiApiKey: 'sk-oai-synthetic',
      geminiApiKey: 'sk-gem-synthetic',
      openrouterApiKey: 'sk-or-synthetic',
      route: route.route,
    };

    await seedCleanInterview('int-fu-1', [{ i: 'Q?' }, { p: 'I check equations on paper.' }], { number: 1 });
    await stub.addPassage({ actor: OWNER, interviewId: 'int-fu-1', span: { turn: 2, start: 0, end: 27 }, code: { codeId: CODE.id }, now: T0 });
    const ccReq = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-fu-1'],
      idempotencyKey: 'cc_for_followup_000000001',
      budget: BUDGET,
      now: T0 + 1,
    });
    if (ccReq.status !== 'accepted') throw new Error('expected accepted');

    installProviderFixture({
      kind: 'success',
      synthesis: {
        patterns: [
          { heading: 'Paper checking', centralIdea: 'Original model central idea.', supporting: ['1.1'], challenging: [] },
          { heading: 'Second pattern', centralIdea: 'Another idea.', supporting: ['1.1'], challenging: [] },
        ],
        divergences: [],
        limitations: [],
      },
    });
    await makeDueNow(ccReq.runId);
    await deliver([await dispatchNextRun()]);

    const listed = await methods.listCrossCaseReadings({ actor: EDITOR, studyId: STUDY });
    if (listed.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    const crossCaseId = listed.readings[0].reading.id;

    // Researcher edits pattern '1'
    expect(
      await methods.setDecision({
        actor: EDITOR,
        target: { kind: 'pattern', crossCaseId, patternId: '1' },
        change: { kind: 'edit', text: 'Researcher replacement central idea.' },
        expectedVersion: 0,
        now: T0 + 5,
      }),
    ).toEqual({ status: 'saved', version: 1 });

    vi.restoreAllMocks();
    const followupProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        name: 'Paper verification follow-up',
        researchQuestion: 'Why do engineers verify on paper?',
        coreQuestions: ['Question one?', 'Question two?', 'Question three?'],
      },
    });

    let charges = 0;
    const first = await generateFollowupFromComparison({
      actor: EDITOR,
      studyId: STUDY,
      crossCaseId,
      patternId: '1',
      idempotencyKey: 'followup_draft_key_000001',
      methods,
      drafts: store.followupDraft(EDITOR),
      keys,
      chargeBudget: async () => {
        charges += 1;
        return { status: 'admitted' };
      },
    });
    expect(first).toMatchObject({
      status: 'generated',
      protocol: { name: 'Paper verification follow-up', parentStudyId: STUDY },
    });
    expect(charges).toBe(1);
    expect(followupProvider.requests).toHaveLength(1);
    expect(JSON.stringify(followupProvider.requests[0].body)).toContain('Researcher replacement central idea.');
    expect(JSON.stringify(followupProvider.requests[0].body)).not.toContain('Original model central idea.');

    // Replay with the same idempotencyKey -> zero additional charges and zero additional provider requests!
    const replayed = await generateFollowupFromComparison({
      actor: EDITOR,
      studyId: STUDY,
      crossCaseId,
      patternId: '1',
      idempotencyKey: 'followup_draft_key_000001',
      methods,
      drafts: store.followupDraft(EDITOR),
      keys,
      chargeBudget: async () => {
        charges += 1;
        return { status: 'admitted' };
      },
    });
    expect(replayed).toEqual(first);
    expect(charges).toBe(1);
    expect(followupProvider.requests).toHaveLength(1);

    // Reusing the same idempotencyKey on a different finding -> key-reuse!
    const reused = await generateFollowupFromComparison({
      actor: EDITOR,
      studyId: STUDY,
      crossCaseId,
      patternId: '2',
      idempotencyKey: 'followup_draft_key_000001',
      methods,
      drafts: store.followupDraft(EDITOR),
      keys,
      chargeBudget: async () => {
        charges += 1;
        return { status: 'admitted' };
      },
    });
    expect(reused).toEqual({ status: 'key-reuse' });
    expect(charges).toBe(1);
    expect(followupProvider.requests).toHaveLength(1);
    await assertCleanReferences();
  });

  it('tolerates an unrecognized historical provider string in model_json on read/list/filter paths while keeping claimRun strict', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-hist-1', [{ i: 'Q?' }, { p: 'Historical provider words here.' }], { number: 1 });
    await stub.addPassage({
      actor: OWNER,
      interviewId: 'int-hist-1',
      span: { turn: 2, start: 0, end: 24 },
      code: { codeId: CODE.id },
      now: T0,
    });

    const retiredModelJson = JSON.stringify({ provider: 'retired-vendor', model: 'legacy-1.0' });
    await sql(
      `INSERT INTO analysis_runs (
         id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
         recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts
       ) VALUES
         ('run-hist-read', 'reading', ?, 'int-hist-1', 1, 1, 1, ?, ?, 'complete', ?, ?, 'none', 0),
         ('run-hist-pending', 'reading', ?, 'int-hist-1', 2, 1, 1, ?, ?, 'pending', ?, ?, 'none', 0),
         ('run-hist-cc', 'crossCase', ?, NULL, NULL, 1, NULL, ?, ?, 'complete', ?, ?, 'none', 0),
         ('run-hist-cc-pending', 'crossCase', ?, NULL, NULL, 1, NULL, ?, ?, 'pending', ?, ?, 'none', 0)`,
      STUDY, retiredModelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 1, T0 + 1,
      STUDY, retiredModelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 2, T0 + 2,
      STUDY, retiredModelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 3, T0 + 3,
      STUDY, retiredModelJson, testEnv.ANALYSIS_RECOVERY_EPOCH, T0 + 4, T0 + 4,
    );
    await sql(`INSERT INTO readings (id, interview_id, run_id, summary) VALUES ('rd-hist-1', 'int-hist-1', 'run-hist-read', 'Historical summary.')`);
    await sql(`INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES ('cc-hist-1', ?, 'run-hist-cc', '{"patterns":[],"divergences":[],"limitations":[]}')`, STUDY);

    // Read/list paths succeed without crashing, omitting the unrecognized model field.
    const listedReadings = await stub.listReadings({ actor: READER, interviewId: 'int-hist-1' });
    expect(listedReadings.status).toBe('readings');
    if (listedReadings.status !== 'readings') throw new Error('expected readings');
    expect(listedReadings.readings).toHaveLength(2);
    expect(listedReadings.readings[0].model).toBeUndefined();
    expect(listedReadings.readings[1].model).toBeUndefined();

    const listedCross = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    expect(listedCross.status).toBe('cross-case-readings');
    if (listedCross.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(listedCross.readings).toHaveLength(1);
    expect(listedCross.readings[0].model).toBeUndefined();
    expect(listedCross.runs).toHaveLength(1);
    expect(listedCross.runs?.[0].model).toBeUndefined();

    // Active check in requestReading sees the active run with unrecognized model as state-changed (does not throw).
    expect(await stub.requestReading({
      actor: EDITOR,
      interviewId: 'int-hist-1',
      expectedGeneration: 2,
      idempotencyKey: 'hist_active_check_key_001',
      budget: BUDGET,
      now: T0 + 10,
    })).toEqual({ status: 'state-changed' });

    // requestCrossCase reading lookup tolerates retired provider in completed reading rows (hits busy due to pending cc run, does not throw).
    expect(await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-hist-1'],
      idempotencyKey: 'hist_cc_lookup_key_00001',
      budget: BUDGET,
      now: T0 + 11,
    })).toEqual({ status: 'busy' });

    // Strict claimRun / buildRunInput still rejects the corrupt/unrecognized provider on execution paths.
    expect(await stub.claimRun({
      runId: 'run-hist-pending',
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_hist_strict_0001',
      now: Date.now(),
    })).toEqual({ status: 'corrupt' });
  });

  it('computes O(1) readingStatus on listInterviews across imported, running, failed, ready, and 5.x interviews', async () => {
    const stub = workspaceStub();
    // 1. Freshly imported interview starts with readingStatus: 'none'.
    const imported = await stub.importInterview({
      actor: EDITOR,
      studyId: STUDY,
      idempotencyKey: 'import_reading_status_01',
      language: 'en',
      turns: [
        { role: 'interviewer', text: 'How did the shift go?' },
        { role: 'participant', text: 'We improvised a paper checklist.' },
      ],
      now: T0,
    });
    expect(imported).toMatchObject({
      status: 'imported',
      interview: { readingStatus: 'none' },
    });
    if (imported.status !== 'imported') throw new Error(imported.status);
    const ivId = imported.interview.id;

    const statusOf = async (id: string) => {
      const listed = await stub.listInterviews({ actor: READER, studyId: STUDY });
      if (listed.status !== 'interviews') throw new Error(listed.status);
      return listed.interviews.find((item) => item.id === id)?.readingStatus;
    };

    expect(await statusOf(ivId)).toBe('none');

    // 2. Request reading -> 'running'.
    const req1 = await stub.requestReading({
      actor: EDITOR,
      interviewId: ivId,
      expectedGeneration: 0,
      idempotencyKey: 'read_status_run_0000001',
      budget: BUDGET,
      now: T0 + 1,
    });
    if (req1.status !== 'accepted') throw new Error(req1.status);
    expect(await statusOf(ivId)).toBe('running');

    // 3. Settle run 1 as failed -> 'failed'.
    expect(await stub.claimRun({
      runId: req1.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_rs_1',
      now: T0 + 2,
    })).toMatchObject({ status: 'claimed' });
    expect(await stub.settleRun({
      runId: req1.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_rs_1',
      outcome: { kind: 'failed', failureKind: 'provider' },
      now: T0 + 3,
    })).toMatchObject({ status: 'written' });
    expect(await statusOf(ivId)).toBe('failed');

    // 4. Request generation 2 and settle complete -> 'ready'.
    const req2 = await stub.requestReading({
      actor: EDITOR,
      interviewId: ivId,
      expectedGeneration: 1,
      idempotencyKey: 'read_status_run_0000002',
      budget: BUDGET,
      now: T0 + 4,
    });
    if (req2.status !== 'accepted') throw new Error(req2.status);
    expect(await statusOf(ivId)).toBe('running');
    expect(await stub.claimRun({
      runId: req2.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_rs_2',
      now: T0 + 5,
    })).toMatchObject({ status: 'claimed' });
    expect(await stub.startRun({
      runId: req2.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_rs_2',
      requiredRemainingMs: 1_000,
      now: T0 + 5,
    })).toMatchObject({ status: 'started' });
    expect(await stub.settleRun({
      runId: req2.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
      claimNonce: 'nonce_rs_2',
      outcome: {
        kind: 'reading',
        reading: { summary: 'Improvised paper checklist.', passages: [] },
        execution: { release: '6.10.0', model: 'gemini-4-carbon-001', routedProvider: null },
      },
      now: T0 + 6,
    })).toMatchObject({ status: 'written' });
    expect(await statusOf(ivId)).toBe('ready');

    // 5. Legacy 5.x record with synthesis reports 'ready'.
    const v5Id = 'iv-v5-ready';
    const v5Record = JSON.stringify({
      id: v5Id,
      studyId: STUDY,
      status: 'completed',
      createdAt: T0,
      completedAt: T0,
      messages: [],
      synthesis: { summary: 'Legacy v5 summary' },
    });
    await sql(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number)
       VALUES (?, ?, ?, 'fp-v5', ?, ?, 99)`,
      v5Id,
      STUDY,
      v5Record,
      T0,
      T0,
    );
    await sql(`UPDATE studies SET next_interview_number = 100 WHERE id = ?`, STUDY);
    expect(await statusOf(v5Id)).toBe('ready');
    await assertCleanReferences();
  });

  it('deduplicates active requestCrossCase runs across interview-only protocol revisions while returning busy when analysis protocol or researchQuestion changed', async () => {
    const stub = workspaceStub();
    await seedCleanInterview('int-dedup-1', [{ i: 'Q?' }, { p: 'We kept a shared notebook.' }], { number: 1 });
    await stub.addPassage({
      actor: OWNER,
      interviewId: 'int-dedup-1',
      span: { turn: 2, start: 0, end: 26 },
      code: { codeId: CODE.id },
      now: T0,
    });

    const first = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-dedup-1'],
      idempotencyKey: 'cc_dedup_key_0000000001',
      budget: BUDGET,
      now: T0 + 1,
    });
    expect(first.status).toBe('accepted');
    if (first.status !== 'accepted') throw new Error(first.status);

    // Fix a thank-you typo via saveInterviewProtocol (advances study revision without touching analysis slice or RQ).
    const read1 = await stub.readStudy({ actor: EDITOR, studyId: STUDY });
    if (read1.status !== 'found') throw new Error(read1.status);
    const ipBase = extractInterviewProtocol(read1.current.protocol);
    const thankYouFixed = Object.fromEntries(
      read1.current.protocol.languages.map((lang) => [lang, 'Thank you very much!']),
    );
    expect(await stub.saveInterviewProtocol({
      actor: EDITOR,
      studyId: STUDY,
      base: ipBase,
      interview: { ...ipBase, thankYou: thankYouFixed },
      idempotencyKey: 'cc_dedup_ip_save_000001',
      now: T0 + 2,
    })).toMatchObject({ status: 'saved' });

    // Requesting the identical comparison under a fresh key deduplicates to the active run!
    const deduped = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-dedup-1'],
      idempotencyKey: 'cc_dedup_key_0000000002',
      budget: BUDGET,
      now: T0 + 3,
    });
    expect(deduped).toEqual({ status: 'existing', runId: first.runId });

    // Changing reading.focus via saveAnalysisProtocol makes a new comparison request return busy while the older run is active.
    const read2 = await stub.readStudy({ actor: EDITOR, studyId: STUDY });
    if (read2.status !== 'found') throw new Error(read2.status);
    const apBase = extractAnalysisProtocol(read2.current.protocol);
    expect(await stub.saveAnalysisProtocol({
      actor: EDITOR,
      studyId: STUDY,
      base: apBase,
      analysis: {
        ...apBase,
        reading: { ...apBase.reading, focus: 'A brand new reading focus.' },
      },
      idempotencyKey: 'cc_dedup_ap_save_000001',
      now: T0 + 4,
    })).toMatchObject({ status: 'saved' });

    const afterFocusChange = await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-dedup-1'],
      idempotencyKey: 'cc_dedup_key_0000000003',
      budget: BUDGET,
      now: T0 + 5,
    });
    expect(afterFocusChange).toEqual({ status: 'busy' });

    // Revert reading.focus back, then change researchQuestion via saveStudyFraming: also returns busy!
    const read3 = await stub.readStudy({ actor: EDITOR, studyId: STUDY });
    if (read3.status !== 'found') throw new Error(read3.status);
    expect(await stub.saveAnalysisProtocol({
      actor: EDITOR,
      studyId: STUDY,
      base: extractAnalysisProtocol(read3.current.protocol),
      analysis: apBase,
      idempotencyKey: 'cc_dedup_ap_save_000002',
      now: T0 + 6,
    })).toMatchObject({ status: 'saved' });
    const frBase = extractStudyFraming(read3.current.protocol);
    expect(await stub.saveStudyFraming({
      actor: EDITOR,
      studyId: STUDY,
      base: frBase,
      framing: { ...frBase, researchQuestion: 'A different research question?' },
      idempotencyKey: 'cc_dedup_fr_save_000001',
      now: T0 + 7,
    })).toMatchObject({ status: 'saved' });

    expect(await stub.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-dedup-1'],
      idempotencyKey: 'cc_dedup_key_0000000004',
      budget: BUDGET,
      now: T0 + 8,
    })).toEqual({ status: 'busy' });
  });

  it('wires per-job thinking effort across reading, crossCase, explore, and follow-up while keeping reading-lens grouping by provider/model and active-run dedup by provider/model/effort', async () => {
    const settings = {
      namespace: testEnv.WORKSPACE_STORE,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '' as const,
      rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
    };
    const methods = createDurableWorkspaceMethods(settings);
    const store = createDurableWorkspaceStore(settings);
    const stub = workspaceStub();
    const route = resolveProviderRoute({ ...testEnv, ...GATEWAY_ENV });
    if (!route.ok) throw new Error('expected valid route');
    const keys = {
      anthropicApiKey: 'sk-ant-synthetic',
      openaiApiKey: 'sk-oai-synthetic',
      geminiApiKey: 'sk-gem-synthetic',
      openrouterApiKey: 'sk-or-synthetic',
      route: route.route,
    };

    // Configure distinct official thinking levels per analysis job via saveAnalysisProtocol.
    const read0 = await stub.readStudy({ actor: EDITOR, studyId: STUDY });
    if (read0.status !== 'found') throw new Error(read0.status);
    const apBase = extractAnalysisProtocol(read0.current.protocol);
    expect(await methods.saveAnalysisProtocol({
      actor: EDITOR,
      studyId: STUDY,
      base: apBase,
      analysis: {
        ...apBase,
        models: {
          reading: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' },
          crossCase: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh' },
          explore: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'max' },
        },
      },
      idempotencyKey: 'effort_ap_save_key_00001',
      now: T0,
    })).toMatchObject({ status: 'saved' });

    await seedCleanInterview('int-eff-1', [{ i: 'What changed?' }, { p: 'We switched to morning huddles.' }], { number: 1 });

    // 1. Request reading 1 (uses protocol.models.reading effort = 'low'); active dedup checks effort too!
    const r1 = await methods.requestReading({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 0,
      idempotencyKey: 'effort_read_low_key_0001',
      budget: BUDGET,
      now: T0 + 1,
    });
    expect(r1).toMatchObject({ status: 'accepted', generation: 1 });
    if (r1.status !== 'accepted') throw new Error('expected accepted');

    // Old consumer without `supportsEffort: true` is refused with `unavailable` so it cannot spend a paid call at medium!
    expect(await stub.claimRun({
      runId: r1.runId,
      recoveryEpoch: String(testEnv.ANALYSIS_RECOVERY_EPOCH),
      claimNonce: 'old-consumer-nonce-0001',
      supportsGroups: true,
      now: T0 + 1,
    })).toEqual({ status: 'unavailable' });

    // Same provider + model + effort ('low') deduplicates to existing run:
    expect(await methods.requestReading({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 0,
      model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' },
      idempotencyKey: 'effort_read_low_key_0002',
      budget: BUDGET,
      now: T0 + 2,
    })).toEqual({ status: 'existing', runId: r1.runId, generation: 1 });

    // Same provider + model at DIFFERENT effort ('high') returns state-changed instead of deduplicating!
    expect(await methods.requestReading({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 0,
      model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
      idempotencyKey: 'effort_read_high_while_active',
      budget: BUDGET,
      now: T0 + 3,
    })).toEqual({ status: 'state-changed' });

    // Execute reading 1 and confirm OpenAI wire body carries reasoning.effort = 'low'.
    const readProvider1 = installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'Low-effort reading summary.',
        passages: [{ turn: 2, quote: 'morning huddles', codeId: CODE.id, proposedCode: null, reason: 'Routine.' }],
      },
    });
    await makeDueNow(r1.runId);
    await deliver([await dispatchNextRun()]);
    expect((readProvider1.requests[0].body as { reasoning?: { effort?: string } }).reasoning).toEqual({ effort: 'low' });
    vi.restoreAllMocks();
    queue = captureQueue();

    // 2. Request contrasting reading 2 on the SAME provider/model at effort 'high':
    // reading-lens grouping (`sameModelChoice`) still groups both generations under `openai / gpt-6.2-sol` and pins generation 2!
    const r2 = await methods.requestReading({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 1,
      model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
      idempotencyKey: 'effort_read_high_key_0001',
      budget: BUDGET,
      now: T0 + 4,
    });
    expect(r2).toMatchObject({ status: 'accepted', generation: 2 });
    if (r2.status !== 'accepted') throw new Error('expected accepted');

    // Reusing idempotencyKey with OpenRouter colon slug `{ model: 'openai/gpt-6.2-sol:high' }` (no effort) vs `{ model: 'openai/gpt-6.2-sol', effort: 'high' }` never collides!
    expect(await stub.requestReadingV9({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 1,
      model: { provider: 'openai', model: 'gpt-6.2-sol:high' },
      idempotencyKey: 'effort_read_high_key_0001',
      budget: BUDGET,
      now: T0 + 4,
    })).toEqual({ status: 'invalid' });

    const readProvider2 = installProviderFixture({
      kind: 'success',
      synthesis: {
        summary: 'High-effort reading summary.',
        passages: [{ turn: 2, quote: 'switched to morning huddles', codeId: CODE.id, proposedCode: null, reason: 'Deeper.' }],
      },
    });
    await makeDueNow(r2.runId);
    await deliver([await dispatchNextRun()]);
    expect((readProvider2.requests[0].body as { reasoning?: { effort?: string } }).reasoning).toEqual({ effort: 'high' });
    vi.restoreAllMocks();
    queue = captureQueue();

    const readingsReply = await stub.listReadings({ actor: READER, interviewId: 'int-eff-1' });
    if (readingsReply.status !== 'readings') throw new Error('expected readings');
    expect(readingsReply.readings.map((entry) => entry.model)).toEqual([
      { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' },
      { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
    ]);

    // 3. Cross-case with `readingModel: { provider: 'openai', model: 'gpt-6.2-sol' }` matches the lens (generation 2's passage)
    // and active cross-case dedup checks `sameModelAndEffort`.
    const cc1 = await methods.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-eff-1'],
      readingModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
      idempotencyKey: 'effort_cc_xhigh_key_0001',
      budget: BUDGET,
      now: T0 + 5,
    });
    expect(cc1.status).toBe('accepted');
    if (cc1.status !== 'accepted') throw new Error('expected accepted');

    // Old consumer without `supportsEffort: true` is refused on the `'xhigh'` cross-case run.
    expect(await stub.claimRun({
      runId: cc1.runId,
      recoveryEpoch: String(testEnv.ANALYSIS_RECOVERY_EPOCH),
      claimNonce: 'old-consumer-cc-nonce-01',
      supportsGroups: true,
      now: T0 + 5,
    })).toEqual({ status: 'unavailable' });

    // Same model at DIFFERENT effort ('low') while 'xhigh' run is active -> busy!
    expect(await methods.requestCrossCase({
      actor: EDITOR,
      studyId: STUDY,
      interviewIds: ['int-eff-1'],
      readingModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
      model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' },
      idempotencyKey: 'effort_cc_low_busy_key_01',
      budget: BUDGET,
      now: T0 + 6,
    })).toEqual({ status: 'busy' });

    const ccProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        patterns: [{ heading: 'Morning huddles', centralIdea: 'Daily coordination.', supporting: ['1.1'], challenging: [] }],
        divergences: [],
        limitations: [],
      },
    });
    await makeDueNow(cc1.runId);
    await deliver([await dispatchNextRun()]);
    expect((ccProvider.requests[0].body as { reasoning?: { effort?: string } }).reasoning).toEqual({ effort: 'xhigh' });
    expect(JSON.stringify(ccProvider.requests[0].body)).toContain('switched to morning huddles');
    vi.restoreAllMocks();

    const ccList = await stub.listCrossCaseReadings({ actor: READER, studyId: STUDY });
    if (ccList.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(ccList.readings[0].model).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh' });

    // 4. Follow-up study drafting uses `protocol.models.crossCase.effort` ('xhigh').
    const fuProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        name: 'Huddles follow-up',
        researchQuestion: 'How do huddles scale?',
        coreQuestions: ['What happens when someone misses one?'],
      },
    });
    const fu = await generateFollowupFromComparison({
      actor: EDITOR,
      studyId: STUDY,
      crossCaseId: ccList.readings[0].reading.id,
      patternId: '1',
      idempotencyKey: 'effort_followup_key_00001',
      methods,
      drafts: store.followupDraft(EDITOR),
      keys,
      chargeBudget: async () => ({ status: 'admitted' }),
    });
    expect(fu.status).toBe('generated');
    expect((fuProvider.requests[0].body as { reasoning?: { effort?: string } }).reasoning).toEqual({ effort: 'xhigh' });
    vi.restoreAllMocks();

    // 5. Whole-transcript exploration (`askWholeTranscripts`) uses `protocol.models.explore.effort` ('max').
    const exploreProvider = installProviderFixture({
      kind: 'success',
      synthesis: {
        answer: 'Teams switched to morning huddles.',
        findings: [{
          heading: 'Huddles',
          interpretation: 'Morning sync replaced ad-hoc notes.',
          supporting: [{ interviewIndex: 1, turnIndex: 2, quote: 'We switched to morning huddles.' }],
          challenging: [],
          uncertain: [],
        }],
        limitations: ['Single interview.'],
      },
    });
    const asked = await askWholeTranscripts({
      actor: EDITOR,
      studyId: STUDY,
      question: 'How do teams coordinate?',
      idempotencyKey: 'effort_explore_max_key_01',
      methods,
      notebook: store.exploration(EDITOR),
      receiptSecret: 'synthetic-receipt-secret-for-test-only',
      keys,
      chargeBudget: async () => ({ status: 'admitted' }),
    });
    expect(asked.status).toBe('answered');
    expect((exploreProvider.requests[0].body as { reasoning?: { effort?: string } }).reasoning).toEqual({ effort: 'max' });

    // 6. Export (`study.json`, `interviews.jsonl`, `readings.csv`, `README.md`) & `/mcp` `readStudyExport` preserve per-run `effort`.
    const expStudy = await methods.readExportStudy({ actor: READER, studyId: STUDY });
    const expPages = await methods.readExportInterviews({ actor: READER, studyId: STUDY, cursor: null, maximum: 10 });
    if (expStudy.status !== 'found' || expPages.status !== 'page') throw new Error('expected export');
    const expCtx = buildStudyExportContext(expStudy);
    const metadata = buildStudyMetadataObject(expCtx, new Date(T0));
    expect(metadata.comparisons[0].requestedModel).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh' });
    expect(metadata.comparisons[0].readingModel).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' });

    const projected = projectExportInterview(expCtx, expPages.items[0]);
    expect(projected.readings.map((r) => r.requestedModel)).toEqual([
      { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' },
      { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
    ]);
    expect(readingsV2CsvHeader()).toContain('"requested_provider","requested_model","requested_effort","served_model"');
    const csvRows = readingsV2CsvRows(projected);
    expect(csvRows).toContain('"openai","gpt-6.2-sol","low"');
    expect(csvRows).toContain('"openai","gpt-6.2-sol","high"');
    const readme = buildExportV2Readme(expCtx);
    expect(readme).toContain('- `requested_effort`:');
    expect(readme).toContain('(none, minimal, low, medium, high, xhigh, or max)');

    const mcpReadings = await readStudyExport(methods, READER, { studyId: STUDY, artifact: 'readings' });
    expect(mcpReadings).toMatchObject({
      status: 'artifact',
      artifact: 'readings',
      readings: [
        { requestedModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' } },
        { requestedModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' } },
      ],
    });
    const mcpComparisons = await readStudyExport(methods, READER, { studyId: STUDY, artifact: 'comparisons' });
    expect(mcpComparisons).toMatchObject({
      status: 'artifact',
      artifact: 'comparisons',
      comparisons: [
        {
          requestedModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh' },
          readingModel: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
        },
      ],
    });

    // Legacy `requestReadingV8` strips `effort` on DO.
    const v8Read = await stub.requestReadingV8({
      actor: EDITOR,
      interviewId: 'int-eff-1',
      expectedGeneration: 2,
      model: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'max' },
      idempotencyKey: 'legacy_v8_strip_effort_01',
      budget: BUDGET,
      now: T0 + 10,
    });
    expect(v8Read).toMatchObject({ status: 'accepted', generation: 3 });
    const afterV8List = await stub.listReadings({ actor: READER, interviewId: 'int-eff-1' });
    if (afterV8List.status !== 'readings') throw new Error('expected readings');
    expect(afterV8List.readings[2].model).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5' });

    await assertCleanReferences();
  });
});
