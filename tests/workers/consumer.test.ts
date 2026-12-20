// The real Queue consumer against the real WorkspaceStore with synthetic
// provider HTTP. The alarm dispatches into an intercepted producer; captured
// envelopes are delivered with createMessageBatch and every acknowledgement is
// asserted explicitly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import {
  ANALYSIS_ATTACH_MARGIN_MS,
  QUEUED_SYNTHESIS_DEADLINE_MS,
} from '../../src/lib/storage/analysisProtocol';
import { TRANSPORT_RETRY_DELAY_SECONDS } from '../../cloudflare/analysis/consumer';
import { testEnv, workspaceStub } from './helpers';
import {
  captureConsole,
  captureQueue,
  deleteInterviewLikeStudyDeletion,
  deliver,
  editStudy,
  fenceOf,
  GATEWAY_BASE,
  GATEWAY_ENV,
  installProviderFixture,
  jobRow,
  mutationSeq,
  OWNER_ACTOR,
  OWNER_PERSON_ID,
  PROVIDER_MODELS,
  readingRow,
  READING_REPLY,
  resetWorkspace,
  seedInterview,
  seedJob,
  sqlRows,
  sqlRun,
  TRANSCRIPT_MARKER,
  type QueueCapture,
} from './jobFixtures';

const OTHER_EPOCH = 'ep_ffffffffffffffffffffffffffffffff';
/** Each provider's request URL under the test Worker's gateway. */
const GATEWAY_URL = {
  claude: `${GATEWAY_BASE}/anthropic/v1/messages`,
  openai: `${GATEWAY_BASE}/openai/responses`,
  gemini: `${GATEWAY_BASE}/google-ai-studio/v1beta/interactions`,
  openrouter: `${GATEWAY_BASE}/openrouter/chat/completions`,
} as const;

let queue: QueueCapture;

beforeEach(async () => {
  await resetWorkspace();
  queue = captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function dispatchOnce(): Promise<unknown> {
  const before = queue.messages.length;
  expect(await runDurableObjectAlarm(workspaceStub())).toBe(true);
  expect(queue.messages.length).toBe(before + 1);
  return queue.messages[queue.messages.length - 1];
}

describe('end-to-end durable analysis', () => {
  it('dispatches, claims, starts, calls the frozen provider once and attaches actual provenance', async () => {
    const job = await seedJob({ provider: 'claude' });
    const provider = installProviderFixture({ kind: 'success' });
    const message = await dispatchOnce();
    const result = await deliver([message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({ provider: 'claude', url: GATEWAY_URL.claude });
    expect(provider.requests[0].body).toMatchObject({ model: PROVIDER_MODELS.claude.requested });
    expect(provider.unexpected).toEqual([]);
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'complete', generation: 1, spec_revision: 1, next_due_at: null });
    expect(await readingRow(job.interviewId)).toMatchObject({ run_id: job.runId, summary: READING_REPLY.summary });
    expect(await workspaceStub().listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId })).toMatchObject({
      status: 'readings',
      readings: [{
        runId: job.runId,
        generation: 1,
        specRevision: 1,
        state: 'complete',
        summary: READING_REPLY.summary,
        execution: { model: PROVIDER_MODELS.claude.served, routedProvider: null },
      }],
    });
  });

  it('writes readings in the study protocol readingLanguage when set, and omits language override when unset', async () => {
    const chinese = await seedJob({ provider: 'claude', readingLanguage: 'zh' });
    const provider = installProviderFixture({ kind: 'success' });
    const result = await deliver([chinese.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    expect(JSON.stringify(provider.requests[0].body)).toContain('Simplified Chinese');

    const unset = await seedJob({ provider: 'claude' });
    const second = installProviderFixture({ kind: 'success' });
    await deliver([unset.message]);
    expect(JSON.stringify(second.requests[0].body)).not.toContain('Simplified Chinese');
  });

  it('executes the frozen provider, model and revision after the study is edited before claim', async () => {
    const job = await seedJob({ provider: 'openai' });
    const provider = installProviderFixture({ kind: 'success' });
    await editStudy(job.studyId, (current) => ({
      ...current,
      name: 'Edited protocol name',
      models: {
        interview: { provider: 'claude', model: 'claude-opus-5' },
        reading: { provider: 'claude', model: 'claude-opus-5' },
        crossCase: { provider: 'claude', model: 'claude-opus-5' },
        explore: { provider: 'claude', model: 'claude-opus-5' },
      },
    }));
    const result = await deliver([job.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]).toMatchObject({ provider: 'openai' });
    expect(provider.requests[0].body).toMatchObject({ model: PROVIDER_MODELS.openai.requested });
    expect(JSON.stringify(provider.requests[0].body)).not.toContain('Edited protocol name');
    expect(await jobRow(job.runId)).toMatchObject({ state: 'complete', spec_revision: 1 });
  });

  it('keeps the frozen revision when the study changes between the provider result and attachment', async () => {
    const job = await seedJob({ provider: 'gemini' });
    const provider = installProviderFixture({ kind: 'hang' });
    const delivery = deliver([job.message]);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 5_000, interval: 10 });
    await editStudy(job.studyId, (current) => ({
      ...current,
      models: { ...current.models, reading: { provider: 'gemini', model: 'gemini-4-carbon' } },
    }));
    provider.release();
    const result = await delivery;
    expect(result.explicitAcks).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'complete', spec_revision: 1 });
    expect(provider.requests).toHaveLength(1);
  });

  it('reads keys from the current env only and never persists or logs them or participant content', async () => {
    const job = await seedJob({ provider: 'openrouter' });
    installProviderFixture({ kind: 'status', status: 500 });
    const output = captureConsole();
    const message = await dispatchOnce();
    await deliver([message]);
    const rows = JSON.stringify(await sqlRows(`SELECT * FROM analysis_runs`)) + JSON.stringify(await sqlRows(`SELECT * FROM readings`));
    const key = testEnv.OPENROUTER_API_KEY as string;
    expect(rows).not.toContain(key);
    expect(JSON.stringify(queue.messages)).not.toContain(key);
    expect(output.text()).not.toContain(key);
    expect(output.text()).not.toContain(TRANSCRIPT_MARKER);
    expect(output.text()).toContain('"event":"analysis.job"');
    expect(job.runId).toBeTruthy();
  });

  it('records failed/provider without any provider request when the frozen provider key is missing', async () => {
    const job = await seedJob({ provider: 'gemini' });
    const provider = installProviderFixture({ kind: 'success' });
    const result = await deliver([job.message], { env: { GEMINI_API_KEY: '' } });
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', started_at: null });
  });

  it.each([
    ['an SDK base-URL override', { ANTHROPIC_BASE_URL: 'https://attacker.invalid' }],
    ['an SDK custom-header override', { ANTHROPIC_CUSTOM_HEADERS: 'x-synthetic: 1' }],
  ])('refuses %s before the start marker, without any provider request', async (_label, env) => {
    const job = await seedJob({ provider: 'claude' });
    const provider = installProviderFixture({ kind: 'success' });
    const output = captureConsole();
    const result = await deliver([job.message], { env });
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(provider.unexpected).toEqual([]);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', started_at: null });
    expect(output.text()).toContain('"reason":"provider-route-invalid"');
    expect(output.text()).not.toContain('attacker');
  });

  it('sends a frozen model this release does not list, and the provider\'s rejection is a provider failure', async () => {
    const retired = { provider: 'openai' as const, model: 'gpt-retired' };
    const job = await seedJob({
      provider: 'openai',
      protocolOverrides: { models: { interview: retired, reading: retired, crossCase: retired, explore: retired } },
    });
    const provider = installProviderFixture({ kind: 'status', status: 404 });
    const output = captureConsole();
    const result = await deliver([job.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0].body).toMatchObject({ model: 'gpt-retired' });
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'failed', failure_kind: 'provider' });
    expect(row.started_at).not.toBeNull();
    expect(output.text()).toContain('"reason":"provider-failure"');
  });

  it('records failed/provider before the start marker, without any provider request, when the frozen adapter cannot be loaded', async () => {
    const job = await seedJob({ provider: 'openrouter' });
    const provider = installProviderFixture({ kind: 'success' });
    const output = captureConsole();
    vi.doMock('../../src/lib/providers/openrouter', () => {
      throw new Error('synthetic adapter load failure');
    });
    let result: Awaited<ReturnType<typeof deliver>>;
    try {
      result = await deliver([job.message]);
    } finally {
      vi.doUnmock('../../src/lib/providers/openrouter');
    }
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(0);
    expect(provider.unexpected).toEqual([]);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', started_at: null });
    const events = output.text().split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
    expect(events).toContainEqual(expect.objectContaining({
      event: 'analysis.job', operation: 'execute', reason: 'provider-failure', provider: 'openrouter',
    }));
  });
});

describe('delivery envelopes', () => {
  it('sends an unknown message version to the dead-letter path without any RPC or provider call', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const result = await deliver([{ ...job.message, v: 2 }]);
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    expect(result.retryOptions).toEqual([undefined]);
    expect(provider.requests).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', claim_nonce: null });
  });

  it('acknowledges malformed, foreign-workspace and foreign-epoch envelopes without writes', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const before = await mutationSeq();
    const result = await deliver([
      { ...job.message, transcript: 'x' },
      { ...job.message, runId: '' },
      'not an object',
      { ...job.message, workspaceId: 'ws_ffffffffffffffffffffffffffffffff' },
      { ...job.message, recoveryEpoch: OTHER_EPOCH },
    ]);
    expect(result.explicitAcks).toHaveLength(5);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(0);
    expect(await mutationSeq()).toBe(before);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', claim_nonce: null });
  });

  it('acknowledges duplicate and out-of-order deliveries without a second provider call or write', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    const afterFirst = await mutationSeq();
    const duplicate = await deliver([job.message, job.message]);
    expect(duplicate.explicitAcks).toHaveLength(2);
    expect(provider.requests).toHaveLength(1);
    expect(await mutationSeq()).toBe(afterFirst);

    const retry = await workspaceStub().requestReading({
      actor: OWNER_ACTOR,
      interviewId: job.interviewId,
      expectedGeneration: 1,
      idempotencyKey: 'out-of-order-retry-key-01',
      budget: { counters: [{ key: 'a'.repeat(64), maximum: 10, windowSeconds: 3_600 }] },
      now: Date.now(),
    });
    expect(retry).toMatchObject({ status: 'accepted', generation: 2 });
    const beforeOld = await mutationSeq();
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    expect(await mutationSeq()).toBe(beforeOld);
  });

  it('retries transport, without a provider call, when the claim outcome cannot be confirmed', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const namespace = testEnv.WORKSPACE_STORE;
    const brokenNamespace = {
      getByName: () => ({ claimRun: async () => { throw new Error('synthetic RPC loss'); } }),
      jurisdiction: () => brokenNamespace,
    };
    const result = await deliver([job.message], { env: { WORKSPACE_STORE: brokenNamespace as unknown as typeof namespace } });
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    expect(result.retryOptions).toEqual([{ delaySeconds: TRANSPORT_RETRY_DELAY_SECONDS }]);
    expect(provider.requests).toHaveLength(0);
  });

  it('passes supportsGroups to claimRun and retries without a provider call when claimRun replies unavailable', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const seenClaims: unknown[] = [];
    const namespace = testEnv.WORKSPACE_STORE;
    const refusingNamespace = {
      getByName: () => ({
        claimRun: async (input: unknown) => {
          seenClaims.push(input);
          return { status: 'unavailable' };
        },
      }),
      jurisdiction: () => refusingNamespace,
    };
    const result = await deliver([job.message], {
      env: { WORKSPACE_STORE: refusingNamespace as unknown as typeof namespace },
    });
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    expect(result.retryOptions).toEqual([{ delaySeconds: TRANSPORT_RETRY_DELAY_SECONDS }]);
    expect(provider.requests).toHaveLength(0);
    expect(seenClaims).toHaveLength(1);
    expect(seenClaims[0]).toMatchObject({ runId: job.runId, supportsGroups: true, supportsEffort: true });
  });

  it('claims and executes a grouped cross-case run end-to-end with supportsGroups, attaching the comparison with its group and model metadata', async () => {
    const first = await seedInterview({ provider: 'openai' });
    const iv1 = first.interviewId;
    const iv2 = `${iv1}-second`;
    const digest2 = `${iv1}-digest-2`;
    const links = await sqlRows<{ id: string }>('SELECT id FROM participant_links WHERE study_id = ?', first.studyId);
    const now = Date.now();
    await sqlRun(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, ?, 1, 'en', ?, ?, ?, ?, 'finished')`,
      digest2, first.studyId, links[0].id, now - 2_000, now - 1_000, now + 3_600_000, now,
    );
    await sqlRun(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json) VALUES
       (?, 1, ?, 'interviewer', 'What changed for you?', NULL, '{"covered":[],"revisit":[],"profile":[],"concludes":false,"execution":{"release":"6.0.0","model":"gpt-fixture","routedProvider":null}}'),
       (?, 2, ?, 'participant', ?, 'msg-group-2', NULL)`,
      digest2, now - 2_000, digest2, now - 1_000, 'Second group words differ from the first.',
    );
    await sqlRun(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, sample_fixture, number, session_digest, ending)
       VALUES (?, ?, ?, ?, 0, 2, ?, 'finished')`,
      iv2, first.studyId, now - 2_000, now, digest2,
    );
    await sqlRun('UPDATE studies SET next_interview_number = 3 WHERE id = ?', first.studyId);
    await sqlRun(
      `INSERT INTO passages (id, interview_id, reading_id, added_by, span_turn, span_start, span_end, text, code_id, code_proposed, model_reason)
       VALUES (?, ?, NULL, ?, 2, 0, 10, 'First week', NULL, NULL, NULL)`,
      `${iv1}-person-passage`, iv1, OWNER_PERSON_ID,
    );
    await sqlRun(
      `INSERT INTO passages (id, interview_id, reading_id, added_by, span_turn, span_start, span_end, text, code_id, code_proposed, model_reason)
       VALUES (?, ?, NULL, ?, 2, 0, 12, 'Second group', NULL, NULL, NULL)`,
      `${iv2}-person-passage`, iv2, OWNER_PERSON_ID,
    );

    const req = await workspaceStub().requestCrossCase({
      actor: OWNER_ACTOR,
      studyId: first.studyId,
      interviewIds: [iv1, iv2],
      groups: [
        { id: 'grp-one', label: 'Group One', interviewIds: [iv1] },
        { id: 'grp-two', label: 'Group Two', interviewIds: [iv2] },
      ],
      idempotencyKey: 'consumer-grouped-cc-key-0001',
      budget: { counters: [{ key: 'f'.repeat(64), maximum: 10, windowSeconds: 3600 }] },
      now,
    });
    expect(req).toMatchObject({ status: 'accepted' });
    if (req.status !== 'accepted') throw new Error('expected grouped run accepted');

    const provider = installProviderFixture({
      kind: 'success',
      synthesis: { patterns: [], divergences: [], limitations: [] },
    });
    const result = await deliver([{
      v: 1,
      workspaceId: testEnv.WORKSPACE_ID,
      runId: req.runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
    }]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(await jobRow(req.runId)).toMatchObject({ state: 'complete', model_json: expect.any(String) });

    const listed = await workspaceStub().listCrossCaseReadings({ actor: OWNER_ACTOR, studyId: first.studyId });
    if (listed.status !== 'cross-case-readings') throw new Error('expected cross-case-readings');
    expect(listed.readings).toHaveLength(1);
    expect(listed.readings[0].groups).toEqual([
      { id: 'grp-one', label: 'Group One', interviewIds: [iv1], originalCount: 1 },
      { id: 'grp-two', label: 'Group Two', interviewIds: [iv2], originalCount: 1 },
    ]);
    expect(listed.readings[0].model).toEqual({ ...first.protocol.models.crossCase, effort: 'medium' });
    expect(await runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql))).toEqual({});
  });
});

describe('response loss and crashes', () => {
  it('replays a lost claim reply with the same nonce and never lets a second invocation call the provider', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'hang' });
    const first = deliver([job.message]);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 5_000, interval: 10 });
    const second = await deliver([job.message]);
    expect(second.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    provider.release();
    expect((await first).explicitAcks).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'complete' });
  });

  it('replays a lost claim reply once through a failing transport and proceeds with the same nonce', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const real = testEnv.WORKSPACE_STORE;
    let claimCalls = 0;
    const nonces: string[] = [];
    const flaky = {
      jurisdiction: () => flaky,
      getByName: (name: string) => {
        const stub = real.getByName(name);
        return {
          claimRun: async (input: { claimNonce: string }) => {
            claimCalls += 1;
            nonces.push(input.claimNonce);
            const outcome = await stub.claimRun(input as never);
            if (claimCalls === 1) throw new Error('synthetic lost reply after commit');
            return outcome;
          },
          startRun: (input: never) => stub.startRun(input),
          settleRun: (input: never) => stub.settleRun(input),
        };
      },
    };
    const result = await deliver([job.message], { env: { WORKSPACE_STORE: flaky as unknown as typeof real } });
    expect(result.explicitAcks).toHaveLength(1);
    expect(claimCalls).toBe(2);
    expect(new Set(nonces).size).toBe(1);
    expect(provider.requests).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'complete' });
  });

  it('does not call the provider when the start marker cannot be confirmed', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const real = testEnv.WORKSPACE_STORE;
    const noStart = {
      jurisdiction: () => noStart,
      getByName: (name: string) => {
        const stub = real.getByName(name);
        return {
          claimRun: (input: never) => stub.claimRun(input),
          startRun: async (input: never) => {
            await stub.startRun(input);
            throw new Error('synthetic lost start reply');
          },
          settleRun: (input: never) => stub.settleRun(input),
        };
      },
    };
    const result = await deliver([job.message], { env: { WORKSPACE_STORE: noStart as unknown as typeof real } });
    expect(result.retryMessages).toHaveLength(1);
    expect(result.retryOptions).toEqual([{ delaySeconds: TRANSPORT_RETRY_DELAY_SECONDS }]);
    expect(provider.requests).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'started' });
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
  });

  it('recovers a lost attach reply from the terminal receipt without calling the provider again', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const real = testEnv.WORKSPACE_STORE;
    const outcomes: unknown[] = [];
    const lostReply = {
      jurisdiction: () => lostReply,
      getByName: (name: string) => {
        const stub = real.getByName(name);
        return {
          claimRun: (input: never) => stub.claimRun(input),
          startRun: (input: never) => stub.startRun(input),
          settleRun: async (input: never) => {
            const outcome = await stub.settleRun(input);
            outcomes.push(outcome);
            if (outcomes.length === 1) throw new Error('synthetic lost attach reply after commit');
            return outcome;
          },
        };
      },
    };
    const result = await deliver([job.message], { env: { WORKSPACE_STORE: lostReply as unknown as typeof real } });
    expect(result.explicitAcks).toHaveLength(1);
    expect(outcomes).toEqual([{ status: 'written', replayed: false }, { status: 'written', replayed: true }]);
    expect(provider.requests).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'complete' });
  });

  it('acknowledges without a false failure when the attach reply is lost, leaving the watchdog to settle it', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const real = testEnv.WORKSPACE_STORE;
    const noFinish = {
      jurisdiction: () => noFinish,
      getByName: (name: string) => {
        const stub = real.getByName(name);
        return {
          claimRun: (input: never) => stub.claimRun(input),
          startRun: (input: never) => stub.startRun(input),
          settleRun: async () => { throw new Error('synthetic storage outage'); },
        };
      },
    };
    const result = await deliver([job.message], { env: { WORKSPACE_STORE: noFinish as unknown as typeof real } });
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'started' });
    expect(row.next_due_at).toBe(row.claim_expires_at);
  });

  it('turns a started run whose invocation died into recovery-required, and a late delivery never calls again', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const stub = workspaceStub();
    const nonce = crypto.randomUUID();
    await stub.claimRun({ ...fenceOf(job), claimNonce: nonce, now: Date.now() });
    await stub.startRun({
      ...fenceOf(job), claimNonce: nonce, requiredRemainingMs: QUEUED_SYNTHESIS_DEADLINE_MS + ANALYSIS_ATTACH_MARGIN_MS, now: Date.now(),
    });
    await sqlRun(`UPDATE analysis_runs SET claim_expires_at = ?, next_due_at = ? WHERE id = ?`, Date.now() - 1, Date.now() - 1, job.runId);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'recovery-required' });
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(await stub.settleRun({
      ...fenceOf(job),
      claimNonce: nonce,
      now: Date.now(),
      outcome: {
        kind: 'reading',
        reading: { summary: 'Late summary.', passages: [] },
        execution: { release: '6.0.0', model: 'gpt-6.1-sol', routedProvider: null },
      },
    })).toEqual({ status: 'stale' });
  });
});

describe('deletion and restore fences', () => {
  it('acknowledges a queued delivery for a deleted interview without resurrecting it', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    const message = await dispatchOnce();
    await deleteInterviewLikeStudyDeletion(job);
    expect((await deliver([message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(await readingRow(job.interviewId)).toBeNull();
    expect(await sqlRows(`SELECT id FROM interviews WHERE id = ?`, job.interviewId)).toHaveLength(0);
  });

  it('drops a running result after deletion without recreating any record', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'hang' });
    const delivery = deliver([job.message]);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 5_000, interval: 10 });
    await deleteInterviewLikeStudyDeletion(job);
    provider.release();
    expect((await delivery).explicitAcks).toHaveLength(1);
    expect(await readingRow(job.interviewId)).toBeNull();
    expect(await sqlRows(`SELECT id FROM interviews WHERE id = ?`, job.interviewId)).toHaveLength(0);
    expect(await sqlRows(`SELECT id FROM analysis_runs WHERE id = ?`, job.runId)).toHaveLength(0);
  });

  it('rejects old envelopes and claims after the object activates another recovery epoch', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    await sqlRun(`UPDATE workspace_meta SET activated_epoch = ?`, OTHER_EPOCH);
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending', claim_nonce: null });
    await sqlRun(`UPDATE workspace_meta SET activated_epoch = ?`, testEnv.ANALYSIS_RECOVERY_EPOCH);
    expect((await deliver([job.message], { env: { ANALYSIS_RECOVERY_EPOCH: OTHER_EPOCH } })).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
  });

  it('acknowledges deliveries held by frozen maintenance without a provider call', async () => {
    const job = await seedJob();
    const provider = installProviderFixture({ kind: 'success' });
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'frozen'`);
    expect((await deliver([job.message])).explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    await sqlRun(`UPDATE workspace_meta SET maintenance_state = 'open'`);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending' });
  });
});

describe('Cloudflare AI Gateway in the Queue consumer', () => {
  const EXACT = {
    'cf-aig-authorization': `Bearer ${GATEWAY_ENV.CF_AI_GATEWAY_TOKEN}`,
    'cf-aig-collect-log': 'false',
    'cf-aig-collect-log-payload': 'false',
    'cf-aig-skip-cache': 'true',
    'cf-aig-max-attempts': '1',
    'cf-aig-no-wholesale': 'true',
  };
  const cfAig = (headers: Record<string, string>) =>
    Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith('cf-aig-')));

  it.each(['claude', 'openai', 'gemini', 'openrouter'] as const)(
    '%s: one request to the native gateway path with exactly the six cf-aig headers; execution records the served model',
    async (providerName) => {
      const job = await seedJob({ provider: providerName });
      const provider = installProviderFixture({ kind: 'success' });
      const output = captureConsole();
      const result = await deliver([job.message]);
      expect(result.explicitAcks).toHaveLength(1);
      expect(provider.unexpected).toEqual([]);
      expect(provider.requests).toHaveLength(1);
      expect(provider.requests[0].url).toBe(GATEWAY_URL[providerName]);
      expect(cfAig(provider.requests[0].headers)).toEqual(EXACT);
      const row = await jobRow(job.runId);
      expect(row).toMatchObject({ state: 'complete' });
      const receipt = JSON.parse(row.terminal_receipt_json ?? 'null') as { execution?: Record<string, unknown> } | null;
      expect(receipt?.execution).toMatchObject({
        model: PROVIDER_MODELS[providerName].served,
        routedProvider: providerName === 'openrouter' ? 'OpenAI' : null,
      });
      expect(output.text()).not.toContain(GATEWAY_ENV.CF_AI_GATEWAY_TOKEN);
    },
  );

  it.each([
    ['the default gateway', { CF_AI_GATEWAY_ID: 'default' }],
    ['a malformed account ID', { CF_AI_GATEWAY_ACCOUNT_ID: 'acct' }],
    ['a missing Run token', { CF_AI_GATEWAY_TOKEN: '' }],
    ['an env with no gateway settings', { CF_AI_GATEWAY_ACCOUNT_ID: '', CF_AI_GATEWAY_ID: '', CF_AI_GATEWAY_TOKEN: '' }],
  ])('refuses %s before the start marker with zero requests', async (_label, override) => {
    const job = await seedJob({ provider: 'claude' });
    const provider = installProviderFixture({ kind: 'success' });
    const output = captureConsole();
    const result = await deliver([job.message], { env: override as never });
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(0);
    expect(provider.unexpected).toEqual([]);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider', started_at: null });
    expect(output.text()).toContain('"reason":"provider-route-invalid"');
  });

  it('a gateway 401 AiGatewayError after the start marker is a known failure, one request', async () => {
    const job = await seedJob({ provider: 'claude' });
    const provider = installProviderFixture({
      kind: 'status',
      status: 401,
      body: { success: false, name: 'AiGatewayError', httpCode: 401, internalCode: 2009, message: 'Unauthorized' },
    });
    const output = captureConsole();
    const result = await deliver([job.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(provider.requests).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider' });
    expect((await jobRow(job.runId)).started_at).not.toBeNull();
    expect(output.text()).toContain('"origin":"gateway"');
    expect(output.text()).not.toContain('Unauthorized');
  });

  it.each([
    ['a gateway 502', { kind: 'status', status: 502 } as const],
    ['a gateway 524', { kind: 'status', status: 524 } as const],
    ['a dropped connection', { kind: 'network' } as const],
  ])('%s after the start marker is recovery-required with exactly one request', async (_label, behavior) => {
    const job = await seedJob({ provider: 'openai' });
    const provider = installProviderFixture(behavior);
    const result = await deliver([job.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0].url).toBe(GATEWAY_URL.openai);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'recovery-required' });
  });

  it('Gemini requires_continuation stops after one request and settles as invalid-response instead of resending input', async () => {
    const job = await seedJob({ provider: 'gemini' });
    const provider = installProviderFixture({
      kind: 'status',
      status: 200,
      failures: 1,
      body: {
        id: 'interaction_partial',
        model: PROVIDER_MODELS.gemini.served,
        status: 'requires_continuation',
        continuation_token: 'tok_synthetic_hop_1',
        role: 'model',
        created: '2026-09-23T00:00:00Z',
        updated: '2026-09-23T00:00:00Z',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(READING_REPLY) }] }],
      },
    });
    const result = await deliver([job.message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'failed', failure_kind: 'invalid-response' });
  });

  it('OpenRouter status-200 invalid envelope settles as invalid-response and HTTP 413 settles as provider failure', async () => {
    const invalidJob = await seedJob({ provider: 'openrouter' });
    const invalidEnvelope = installProviderFixture({
      kind: 'status',
      status: 200,
      body: { id: 'gen_invalid', object: 'chat.completion' },
    });
    expect((await deliver([invalidJob.message])).explicitAcks).toHaveLength(1);
    expect(invalidEnvelope.requests).toHaveLength(1);
    expect(await jobRow(invalidJob.runId)).toMatchObject({ state: 'failed', failure_kind: 'invalid-response' });
    vi.restoreAllMocks();

    const oversizedJob = await seedJob({ provider: 'openrouter' });
    const oversized = installProviderFixture({
      kind: 'status',
      status: 413,
      body: { error: { code: 413, message: 'Payload Too Large' } },
    });
    expect((await deliver([oversizedJob.message])).explicitAcks).toHaveLength(1);
    expect(oversized.requests).toHaveLength(1);
    expect(await jobRow(oversizedJob.runId)).toMatchObject({ state: 'failed', failure_kind: 'provider' });
  });
});
