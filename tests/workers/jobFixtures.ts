// Synthetic fixtures for durable 6.0 analysis_runs tests. Rows are seeded
// directly with SQL inside the real WorkspaceStore, matching Schema 6 tables
// and reference invariants. Provider HTTP is intercepted at globalThis.fetch;
// any other outbound request fails the test instead of leaving the process.

import { expect, vi } from 'vitest';
import {
  createExecutionContext,
  createMessageBatch,
  getQueueResult,
  runInDurableObject,
} from 'cloudflare:test';
import type { AIProviderType } from '../../src/types';
import type { Protocol } from '../../src/lib/protocol/types';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import type { AnalysisRunMessageV1 } from '../../src/lib/storage/analysisProtocol';
import { armAlarmNoLaterThan, type WorkspaceContext } from '../../cloudflare/workspace/context';
import { CONSUMER_CONTACT_KEY } from '../../cloudflare/workspace/analysis';
import { handleAnalysisBatch, type ConsumerEnv, type ConsumerOptions } from '../../cloudflare/analysis/consumer';
import { makeProtocol } from '../fixtures/protocol';
import { testEnv, workspaceStub } from './helpers';

export const HOUR_MS = 60 * 60 * 1000;
/** Participant speech marker: must never appear in logs, envelopes or run rows. */
export const TRANSCRIPT_MARKER = 'synthetic-participant-speech-7f3a';
export const DEFAULT_PROJECT_ID = '00000000-0000-4000-8000-000000000001';
export const OWNER_PERSON_ID = 'person-owner';
export const OWNER_EMAIL = 'owner@uni.example';
export const OWNER_ACTOR = { kind: 'person', email: OWNER_EMAIL } as const;

export const PROVIDER_MODELS: Readonly<Record<AIProviderType, { requested: string; served: string }>> = {
  openai: { requested: 'gpt-6.1-sol', served: 'gpt-6.1-sol-2026-09-01' },
  claude: { requested: 'claude-sonnet-5', served: 'claude-sonnet-5-20260901' },
  gemini: { requested: 'gemini-3.8-flash', served: 'gemini-3.8-flash-001' },
  openrouter: { requested: 'openai/gpt-6.1-sol', served: 'openai/gpt-6.1-sol-2026-09-01' },
};

export const READING_REPLY = {
  summary: 'Written onboarding reduces friction.',
  passages: [
    {
      turn: 2,
      quote: 'The first week was confusing.',
      codeId: null,
      proposedCode: 'Onboarding friction',
      reason: 'Describes first-week confusion.',
    },
  ],
};

let sequence = 0;
function uniqueId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence}`;
}

function uniqueHex64(seed: number): string {
  return seed.toString(16).padStart(64, '0');
}

export function workspaceContext(state: DurableObjectState): WorkspaceContext {
  return {
    sql: state.storage.sql,
    storage: state.storage,
    env: testEnv as unknown as WorkspaceContext['env'],
    objectName: testEnv.WORKSPACE_ID,
  };
}

export function studyProtocol(provider: AIProviderType, overrides: Partial<Protocol> = {}): Protocol {
  const model = { provider, model: PROVIDER_MODELS[provider].requested };
  return makeProtocol({
    name: 'Synthetic onboarding study',
    models: { interview: model, reading: model, crossCase: model, explore: model },
    ...overrides,
  });
}

/** The test Worker's gateway settings (cloudflare/test/cloudflare.config.ts); fake ids and token. */
export const GATEWAY_ENV = {
  CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CF_AI_GATEWAY_ID: 'oi-workers-test',
  CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
} as const;

export const GATEWAY_BASE = `https://gateway.ai.cloudflare.com/v1/${GATEWAY_ENV.CF_AI_GATEWAY_ACCOUNT_ID}/${GATEWAY_ENV.CF_AI_GATEWAY_ID}`;

/** Delete every row these tests touch, the alarm and recorded consumer contact; restore an open, activated workspace with an owner. */
export async function resetWorkspace(): Promise<void> {
  const stub = workspaceStub();
  await stub.readiness();
  await runInDurableObject(stub, async (_instance, state) => {
    const sql = state.storage.sql;
    for (const table of [
      'memos', 'researcher_decisions', 'passages', 'cross_case_readings', 'readings', 'run_sources', 'analysis_runs',
      'turn_attempts', 'turns', 'sessions', 'study_revisions', 'project_members', 'people', 'projects',
      'exploration_answers', 'analysis_jobs', 'analysis', 'interviews', 'aggregates', 'participant_links',
      'idempotency_receipts', 'deletion_fences', 'budget_windows', 'budget_members', 'studies',
    ]) {
      sql.exec(`DELETE FROM ${table}`);
    }
    const now = Date.now();
    sql.exec(
      `INSERT INTO people (id, email, name, installation_owner, created_at) VALUES (?, ?, 'Owner', 1, ?)`,
      OWNER_PERSON_ID,
      OWNER_EMAIL,
      now,
    );
    sql.exec(
      `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Synthetic project', ?, ?)`,
      DEFAULT_PROJECT_ID,
      now,
      now,
    );
    sql.exec(
      `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')`,
      DEFAULT_PROJECT_ID,
      OWNER_PERSON_ID,
    );
    sql.exec(
      `UPDATE workspace_meta SET maintenance_state = 'open', maintenance_version = 0, activated_epoch = ? WHERE singleton = 1`,
      testEnv.ANALYSIS_RECOVERY_EPOCH,
    );
    state.storage.kv.delete(CONSUMER_CONTACT_KEY);
    await state.storage.deleteAlarm();
  });
}

export type SeededInterview = {
  studyId: string;
  interviewId: string;
  provider: AIProviderType;
  protocol: Protocol;
};

export type SeededJob = SeededInterview & {
  runId: string;
  jobId: string;
  generation: number;
  message: AnalysisRunMessageV1;
};

export type SeedOptions = {
  provider?: AIProviderType;
  studyRevision?: number;
  readingLanguage?: InterviewLanguage;
  protocolOverrides?: Partial<Protocol>;
};

/** A 6.0 study and an ended session kept as an interview, with no reading run yet. */
export async function seedInterview(options: SeedOptions = {}): Promise<SeededInterview> {
  const provider = options.provider ?? 'openai';
  const studyId = uniqueId('study');
  const interviewId = uniqueId('interview');
  const revision = options.studyRevision ?? 1;
  const baseProtocol = studyProtocol(provider, options.protocolOverrides);
  const protocol: Protocol = options.readingLanguage
    ? { ...baseProtocol, reading: { ...baseProtocol.reading, language: options.readingLanguage } }
    : baseProtocol;
  const now = Date.now();
  const linkId = uniqueHex64(sequence * 2 + 1);
  const sessionDigest = uniqueHex64(sequence * 2 + 2);

  await runInDurableObject(workspaceStub(), (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec(
      `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
       VALUES (?, ?, ?, ?, 0, ?, 'open', 2)`,
      studyId,
      revision,
      now,
      now,
      DEFAULT_PROJECT_ID,
    );
    sql.exec(
      `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json)
       VALUES (?, ?, ?, ?, ?)`,
      studyId,
      revision,
      now,
      OWNER_PERSON_ID,
      JSON.stringify(protocol),
    );
    sql.exec(
      `INSERT INTO participant_links (id, study_id, label, created_at) VALUES (?, ?, 'Fixture link', ?)`,
      linkId,
      studyId,
      now,
    );
    sql.exec(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, ?, ?, 'en', ?, ?, ?, ?, 'finished')`,
      sessionDigest,
      studyId,
      linkId,
      revision,
      now - 2_000,
      now - 1_000,
      now + HOUR_MS,
      now,
    );
    sql.exec(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json) VALUES
       (?, 1, ?, 'interviewer', 'What was your first week like?', NULL, '{"covered":[],"revisit":[],"profile":[],"concludes":false,"execution":{"release":"6.0.0","model":"gpt-fixture","routedProvider":null}}'),
       (?, 2, ?, 'participant', ?, 'msg-1', NULL)`,
      sessionDigest,
      now - 2_000,
      sessionDigest,
      now - 1_000,
      `The first week was confusing. ${TRANSCRIPT_MARKER}`,
    );
    sql.exec(
      `INSERT INTO interviews (id, study_id, created_at, completed_at, sample_fixture, number, session_digest, ending)
       VALUES (?, ?, ?, ?, 0, 1, ?, 'finished')`,
      interviewId,
      studyId,
      now - 2_000,
      now,
      sessionDigest,
    );
  });
  return { studyId, interviewId, provider, protocol };
}

/**
 * The state finishSession leaves behind: interview, pending reading run
 * (generation 1), run_sources row, and a committed alarm. The alarm defaults to
 * an hour ahead so tests decide when it runs (runDurableObjectAlarm).
 */
export async function seedJob(options: SeedOptions & { alarmAt?: number } = {}): Promise<SeededJob> {
  const seeded = await seedInterview(options);
  const runId = crypto.randomUUID();
  const revision = options.studyRevision ?? 1;
  const modelJson = JSON.stringify(seeded.protocol.models.reading);
  await runInDurableObject(workspaceStub(), async (_instance, state) => {
    const sql = state.storage.sql;
    const now = Date.now();
    await state.storage.transaction(async () => {
      sql.exec(
        `INSERT INTO analysis_runs (id, kind, study_id, interview_id, generation, spec_revision, collection_revision,
           model_json, recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at)
         VALUES (?, 'reading', ?, ?, 1, ?, ?, ?, ?, 'pending', ?, ?, 'unsent', 0, ?)`,
        runId,
        seeded.studyId,
        seeded.interviewId,
        revision,
        revision,
        modelJson,
        testEnv.ANALYSIS_RECOVERY_EPOCH,
        now,
        now,
        now,
      );
      sql.exec(
        `INSERT INTO run_sources (run_id, ord, interview_id) VALUES (?, 0, ?)`,
        runId,
        seeded.interviewId,
      );
      await armAlarmNoLaterThan(state.storage, options.alarmAt ?? now + HOUR_MS);
    });
  });
  return {
    ...seeded,
    runId,
    jobId: runId,
    generation: 1,
    message: {
      v: 1,
      workspaceId: testEnv.WORKSPACE_ID,
      runId,
      recoveryEpoch: testEnv.ANALYSIS_RECOVERY_EPOCH,
    },
  };
}

export function fenceOf(job: SeededJob) {
  return {
    workspaceId: job.message.workspaceId,
    runId: job.runId,
    recoveryEpoch: job.message.recoveryEpoch,
  };
}

// ---------- Direct SQL access ----------

export async function sqlRows<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): Promise<T[]> {
  return runInDurableObject(workspaceStub(), (_instance, state) => state.storage.sql.exec<T>(query, ...bindings).toArray());
}

export async function sqlRun(query: string, ...bindings: unknown[]): Promise<void> {
  await runInDurableObject(workspaceStub(), (_instance, state) => {
    state.storage.sql.exec(query, ...bindings);
  });
}

export type RunSnapshot = {
  id: string;
  generation: number | null;
  spec_revision: number;
  state: string;
  dispatch_state: string;
  dispatch_attempts: number;
  next_due_at: number | null;
  claim_nonce: string | null;
  claim_expires_at: number | null;
  started_at: number | null;
  failure_kind: string | null;
  model_json: string;
  terminal_receipt_json: string | null;
};

export async function jobRow(runId: string): Promise<RunSnapshot> {
  const rows = await sqlRows<RunSnapshot>(
    `SELECT id, generation, spec_revision, state, dispatch_state, dispatch_attempts, next_due_at, claim_nonce,
            claim_expires_at, started_at, failure_kind, model_json, terminal_receipt_json
       FROM analysis_runs WHERE id = ?`,
    runId,
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

export type ReadingSnapshot = {
  id: string;
  interview_id: string;
  run_id: string;
  summary: string | null;
};

export async function readingRow(interviewId: string): Promise<ReadingSnapshot | null> {
  const rows = await sqlRows<ReadingSnapshot>(
    `SELECT id, interview_id, run_id, summary FROM readings WHERE interview_id = ? ORDER BY rowid DESC LIMIT 1`,
    interviewId,
  );
  return rows[0] ?? null;
}

export async function mutationSeq(): Promise<number> {
  const rows = await sqlRows<{ mutation_seq: number }>(`SELECT mutation_seq FROM workspace_meta`);
  return rows[0].mutation_seq;
}

export async function currentAlarm(): Promise<number | null> {
  return runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm());
}

/** Append a new study revision (a researcher protocol edit). */
export async function editStudy(
  studyId: string,
  mutate: (current: Protocol) => Protocol,
): Promise<void> {
  await runInDurableObject(workspaceStub(), (_instance, state) => {
    const sql = state.storage.sql;
    const row = sql
      .exec<{ revision: number; protocol_json: string }>(
        `SELECT r.revision, r.protocol_json
           FROM studies s JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
          WHERE s.id = ?`,
        studyId,
      )
      .one();
    const nextRevision = row.revision + 1;
    const nextProtocol = mutate(JSON.parse(row.protocol_json) as Protocol);
    const now = Date.now();
    sql.exec(
      `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, ?, ?, ?, ?)`,
      studyId,
      nextRevision,
      now,
      OWNER_PERSON_ID,
      JSON.stringify(nextProtocol),
    );
    sql.exec(`UPDATE studies SET revision = ?, updated_at = ? WHERE id = ?`, nextRevision, now, studyId);
  });
}

/** Delete an interview through the production deleteInterview RPC. */
export async function deleteInterviewLikeStudyDeletion(seeded: SeededInterview): Promise<void> {
  const reply = await workspaceStub().deleteInterview({
    actor: OWNER_ACTOR,
    interviewId: seeded.interviewId,
    now: Date.now(),
  });
  expect(reply).toEqual({ status: 'deleted' });
}

// ---------- Queue ----------

export type QueueCapture = { messages: unknown[]; fail: boolean };

export const SEND_RESPONSE: QueueSendResponse = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };

/** Intercept the producer binding the object uses (the same binding object as testEnv). */
export function captureQueue(): QueueCapture {
  const capture: QueueCapture = { messages: [], fail: false };
  vi.spyOn(testEnv.ANALYSIS_QUEUE, 'send').mockImplementation(async (body: unknown) => {
    if (capture.fail) throw new Error('synthetic queue send failure');
    capture.messages.push(structuredClone(body));
    return SEND_RESPONSE;
  });
  return capture;
}

export type BatchResult = Awaited<ReturnType<typeof getQueueResult>> & {
  /** Options passed to each message.retry() call, in order. */
  retryOptions: Array<QueueRetryOptions | undefined>;
};

/** Deliver messages to the real consumer as one batch; returns explicit acks/retries. */
export async function deliver(
  bodies: unknown[],
  options: ConsumerOptions & { env?: Partial<ConsumerEnv> } = {},
): Promise<BatchResult> {
  const batch = createMessageBatch(
    'oi-test-analysis',
    bodies.map((body, index) => ({ id: `msg-${index}-${uniqueId('m')}`, timestamp: new Date(), attempts: 1, body })),
  );
  const retryOptions: Array<QueueRetryOptions | undefined> = [];
  for (const message of batch.messages) {
    const retry = message.retry.bind(message);
    Object.defineProperty(message, 'retry', {
      configurable: true,
      value: (retryOption?: QueueRetryOptions) => {
        retryOptions.push(retryOption);
        retry(retryOption);
      },
    });
  }
  const ctx = createExecutionContext();
  const env = { ...(testEnv as unknown as ConsumerEnv), ...options.env } as ConsumerEnv;
  await handleAnalysisBatch(batch, env, ctx, options);
  return { ...(await getQueueResult(batch, ctx)), retryOptions };
}

// ---------- Provider HTTP fixtures ----------

export type ProviderBehavior =
  | { kind: 'success'; synthesis?: unknown; servedModel?: string; routedProvider?: string | null }
  /** `failures` bounds the error responses; later requests succeed. Unbounded when absent. */
  | { kind: 'status'; status: number; failures?: number; body?: unknown }
  | { kind: 'network' }
  | { kind: 'hang' }
  | { kind: 'abort' };

export type ProviderRequest = {
  provider: AIProviderType;
  url: string;
  body: unknown;
  at: number;
  /** Lower-case request header names and values. */
  headers: Record<string, string>;
};

export const RETRY_AFTER_MS = '1';

export type ProviderFixture = {
  requests: ProviderRequest[];
  unexpected: string[];
  /** Resolve a pending `hang` request as the provider eventually would. */
  release: () => void;
};

const GATEWAY_SLUGS: Readonly<Record<string, AIProviderType>> = {
  'google-ai-studio': 'gemini',
  anthropic: 'claude',
  openai: 'openai',
  openrouter: 'openrouter',
};

/** The provider behind the fixture installation's own gateway path. */
function providerFor(url: URL): AIProviderType | null {
  if (url.origin === 'https://gateway.ai.cloudflare.com') {
    const [, version, account, gateway, slug] = url.pathname.split('/');
    if (version === 'v1' && account === GATEWAY_ENV.CF_AI_GATEWAY_ACCOUNT_ID && gateway === GATEWAY_ENV.CF_AI_GATEWAY_ID) {
      return GATEWAY_SLUGS[slug] ?? null;
    }
  }
  return null;
}

function successBody(provider: AIProviderType, requestedModel: string, behavior: Extract<ProviderBehavior, { kind: 'success' }>): unknown {
  const text = JSON.stringify(behavior.synthesis ?? READING_REPLY);
  const served = behavior.servedModel ?? PROVIDER_MODELS[provider].served;
  switch (provider) {
    case 'openai':
      return {
        id: 'resp_synthetic', object: 'response', created_at: 1, status: 'completed', model: served,
        output: [{ type: 'message', id: 'msg_synthetic', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
      };
    case 'claude':
      return {
        id: 'msg_synthetic', type: 'message', role: 'assistant', model: served,
        content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      };
    case 'gemini':
      return {
        id: 'interaction_synthetic', model: served, status: 'completed', role: 'model',
        created: '2026-09-23T00:00:00Z', updated: '2026-09-23T00:00:00Z',
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      };
    case 'openrouter':
      return {
        id: 'gen_synthetic', object: 'chat.completion', created: 1, model: served, system_fingerprint: null,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
        openrouter_metadata: {
          attempt: 1,
          attempts: behavior.routedProvider === null ? [] : [{ model: requestedModel, provider: behavior.routedProvider ?? 'OpenAI', status: 200 }],
          endpoints: { available: [], total: 0 },
          is_byok: false,
          region: null,
          requested: requestedModel,
          strategy: 'direct',
          summary: 'synthetic',
        },
      };
  }
}

export function installProviderFixture(behavior: ProviderBehavior): ProviderFixture {
  const fixture: ProviderFixture = { requests: [], unexpected: [], release: () => {} };
  const releases: Array<() => void> = [];
  fixture.release = () => releases.splice(0).forEach((release) => release());
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (init?.signal?.aborted || (input instanceof Request && input.signal.aborted) || request.signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const url = new URL(request.url);
    const provider = providerFor(url);
    if (!provider) {
      fixture.unexpected.push(`${request.method} ${url.origin}${url.pathname}`);
      throw new TypeError('outbound request blocked by test fixture');
    }
    const text = await request.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    fixture.requests.push({
      provider,
      url: `${url.origin}${url.pathname}`,
      body,
      at: Date.now(),
      headers: Object.fromEntries(request.headers.entries()),
    });
    const recovered = behavior.kind === 'status' && fixture.requests.length > (behavior.failures ?? Infinity);
    const answer: ProviderBehavior = recovered ? { kind: 'success' } : behavior;
    switch (answer.kind) {
      case 'success': {
        const requestedModel = (body as { model?: string; chatRequest?: { model?: string } } | null)?.model
          ?? PROVIDER_MODELS[provider].requested;
        return Response.json(successBody(provider, requestedModel, answer));
      }
      case 'status':
        return Response.json(
          answer.body ?? { error: { message: 'synthetic provider error', type: 'synthetic', code: answer.status } },
          { status: answer.status, headers: { 'retry-after': '0', 'retry-after-ms': RETRY_AFTER_MS } },
        );
      case 'network':
        throw new TypeError('synthetic network failure');
      case 'abort':
        throw new DOMException('The operation was aborted.', 'AbortError');
      case 'hang': {
        const signal = request.signal;
        return new Promise<Response>((resolve, reject) => {
          const abort = () => reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
          if (signal.aborted) abort();
          signal.addEventListener('abort', abort);
          releases.push(() => resolve(Response.json(successBody(provider, PROVIDER_MODELS[provider].requested, { kind: 'success' }))));
        });
      }
    }
  });
  return fixture;
}

/** Read everything the code under test wrote to the console. */
export function captureConsole(): { text: () => string } {
  const lines: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
    });
  }
  return { text: () => lines.join('\n') };
}
