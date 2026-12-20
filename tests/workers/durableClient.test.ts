import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { createHmac } from 'node:crypto';
import {
  createDurableWorkspaceMethods,
  createDurableWorkspaceStore,
  mintParticipantLinkCode,
} from '../../src/lib/storage/durableObject';
import { makeProtocol } from '../fixtures/protocol';
import type { ExplorationAnswer } from '../../src/lib/exploration/types';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import { workspaceStub } from './helpers';
import { testEnv } from './helpers';
import {
  captureStoreEvents,
  DAY,
  setMaintenance,
  sha256Hex,
  sql,
  T0,
} from './fixtures';

beforeEach(async () => {
  await reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';
const ACTOR = { kind: 'person', email: 'ada@uni.example' } as const;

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

type Call = { method: string; input: unknown };

/** A structural namespace double that records calls and answers or throws per method. */
function fakeNamespace(answer: (method: string, input: unknown) => unknown) {
  const calls: Call[] = [];
  const names: string[] = [];
  const jurisdictions: string[] = [];
  const makeStub = () =>
    new Proxy({}, {
      get(_target, method: string) {
        return async (input?: unknown) => {
          calls.push({ method, input });
          return answer(method, input);
        };
      },
    });
  const namespace = {
    getByName(name: string) {
      names.push(name);
      return makeStub();
    },
    jurisdiction(jurisdiction: string) {
      jurisdictions.push(jurisdiction);
      return namespace;
    },
  };
  return { namespace, calls, names, jurisdictions };
}

describe('durable client against the real object', () => {
  it('selects the configured workspace and reaches the real object for readiness, projects, studies and links', async () => {
    const store = realStore();
    const methods = realMethods();
    expect(await store.readiness()).toEqual({ status: 'ready', maintenance: 'open' });

    expect(await methods.bootstrapOwner({ email: ACTOR.email, now: T0 })).toMatchObject({ status: 'created' });
    const project = await methods.createProject({ actor: ACTOR, name: 'Field study', now: T0 });
    if (project.status !== 'created') throw new Error(project.status);

    const studyId = crypto.randomUUID();
    const protocol = makeProtocol({ name: 'Onboarding protocol' });
    const saved = await methods.saveRevision({
      actor: ACTOR,
      projectId: project.project.id,
      studyId,
      expectedRevision: 0,
      protocol,
      idempotencyKey: 'create-study-key-0001',
      now: T0,
    });
    expect(saved).toMatchObject({ status: 'saved', revision: 1 });
    expect(await methods.readStudy({ actor: ACTOR, studyId })).toMatchObject({
      status: 'found',
      study: { id: studyId, revision: 1, projectId: project.project.id },
      current: { revision: 1, protocol },
    });

    const created = await methods.createLink({
      actor: ACTOR,
      studyId,
      label: 'Spring cohort',
      expiresAt: T0 + DAY,
      now: T0,
    });
    if (created.status !== 'created') throw new Error(created.status);
    expect(created.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.link.id).toBe(await sha256Hex(created.code));

    const stored = JSON.stringify(await sql(`SELECT * FROM participant_links`));
    expect(stored).toContain(created.link.id);
    expect(stored).not.toContain(created.code);

    expect(await methods.enterLink({ code: created.code, now: T0, presentedSessions: [] }))
      .toMatchObject({ status: 'offered', linkId: created.link.id, studyId, revision: 1 });
    expect(await methods.enterLink({ code: created.code, now: T0 + DAY, presentedSessions: [] }))
      .toEqual({ status: 'expired' });

    await setMaintenance('draining');
    expect(await methods.enterLink({ code: created.code, now: T0, presentedSessions: [] }))
      .toEqual({ status: 'held', reason: 'maintenance' });
  });

  it('minted codes are always 43 base64url characters', () => {
    for (let index = 0; index < 200; index += 1) expect(mintParticipantLinkCode()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('researcher AI admission scope keys are HMAC-salted before they reach storage', async () => {
    const store = realStore();
    const rawKey = 'researcher-ai:greeting:researcher:60:workspace';
    const counters = [{ key: rawKey, maximum: 1, windowSeconds: 60 }];
    expect(await store.admitResearcherAiRequest({ operation: 'greeting', counters, now: T0 })).toEqual({ status: 'admitted' });
    expect(await store.admitResearcherAiRequest({ operation: 'greeting', counters, now: T0 + 1_000 }))
      .toEqual({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 59 });
    const rows = await sql<{ scope_key: string }>(`SELECT scope_key FROM budget_windows`);
    expect(rows).toEqual([{ scope_key: createHmac('sha256', SALT).update(rawKey).digest('hex') }]);
    expect(JSON.stringify(rows)).not.toContain('researcher-ai:');
  });
});

describe('durable client transport contract', () => {
  it('every operation uses a fresh stub selected by the configured name and jurisdiction', async () => {
    const fake = fakeNamespace(() => ({ status: 'not-found' }));
    const methods = createDurableWorkspaceMethods({
      namespace: fake.namespace, workspaceId: 'ws_0123456789abcdef0123456789abcdef', jurisdiction: 'eu', rateLimitSalt: SALT,
    });
    await methods.readStudy({ actor: ACTOR, studyId: 'study-a' });
    await methods.readInterview({ actor: ACTOR, studyId: 'study-a', number: 1 });
    expect(fake.jurisdictions).toEqual(['eu', 'eu']);
    expect(fake.names).toEqual(['ws_0123456789abcdef0123456789abcdef', 'ws_0123456789abcdef0123456789abcdef']);
    expect(fake.calls).toEqual([
      { method: 'readStudy', input: { actor: ACTOR, studyId: 'study-a' } },
      { method: 'readInterview', input: { actor: ACTOR, studyId: 'study-a', number: 1 } },
    ]);
  });

  it('malformed link codes are refused locally without an RPC', async () => {
    const fake = fakeNamespace(() => ({ status: 'offered' }));
    const methods = createDurableWorkspaceMethods({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
    expect(await methods.enterLink({ code: 'short', now: T0, presentedSessions: [] })).toEqual({ status: 'not-found' });
    expect(await methods.enterLink({ code: `${'a'.repeat(42)}=`, now: T0, presentedSessions: [] })).toEqual({ status: 'not-found' });
    expect(fake.calls).toEqual([]);
  });

  it('a thrown RPC is never success: reads are unavailable and writes are ambiguous', async () => {
    const fake = fakeNamespace(() => {
      throw new Error('synthetic transport failure');
    });
    const store = createDurableWorkspaceStore({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
    const methods = createDurableWorkspaceMethods({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
    const unavailable = { status: 'unavailable' };
    const ambiguous = { status: 'ambiguous' };

    expect(await store.readiness()).toEqual(unavailable);
    expect(await store.admitResearcherAiRequest({
      operation: 'greeting',
      counters: [{ key: 'researcher-ai:greeting:researcher:60:workspace', maximum: 1, windowSeconds: 60 }],
      now: T0,
    })).toEqual(unavailable);
    expect(await store.exploration(ACTOR).get({ studyId: 's', answerId: 'a' })).toEqual(unavailable);
    expect(await methods.readStudy({ actor: ACTOR, studyId: 's' })).toEqual(unavailable);
    expect(await methods.listStudies({ actor: ACTOR, projectId: 'p', now: T0 })).toEqual(unavailable);
    expect(await methods.enterLink({ code: 'a'.repeat(43), now: T0, presentedSessions: [] })).toEqual(unavailable);

    expect(await methods.saveRevision({
      actor: ACTOR, projectId: 'p', studyId: 's', expectedRevision: 0, protocol: makeProtocol(), idempotencyKey: 'key-00000000000001', now: T0,
    })).toEqual(ambiguous);
    expect(await methods.deleteStudy({ actor: ACTOR, studyId: 's', now: T0 })).toEqual(ambiguous);
    expect(await methods.createLink({ actor: ACTOR, studyId: 's', label: 'Spring', expiresAt: null, now: T0 })).toEqual(ambiguous);
    expect(await methods.revokeLink({ actor: ACTOR, linkId: 'a'.repeat(64), now: T0 })).toEqual(ambiguous);
  });

  it('a reply outside an operation\'s closed status union is never passed through and never logged verbatim', async () => {
    const events = captureStoreEvents();
    const fake = fakeNamespace(() => ({ status: 'surprise' }));
    const store = createDurableWorkspaceStore({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
    const methods = createDurableWorkspaceMethods({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });

    expect(await store.readiness()).toEqual({ status: 'unavailable' });
    expect(await store.admitResearcherAiRequest({
      operation: 'greeting',
      counters: [{ key: 'researcher-ai:greeting:researcher:60:workspace', maximum: 1, windowSeconds: 60 }],
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await methods.readStudy({ actor: ACTOR, studyId: 's' })).toEqual({ status: 'unavailable' });
    expect(await methods.deleteStudy({ actor: ACTOR, studyId: 's', now: T0 })).toEqual({ status: 'ambiguous' });

    const logged = events();
    expect(new Set(logged.map((event) => event.operation))).toEqual(new Set(fake.calls.map((call) => call.method)));
    for (const event of logged) expect(event).toMatchObject({ event: 'workspace.store', reason: 'unknown-outcome' });
    expect(JSON.stringify(logged)).not.toContain('surprise');
  });

  it('readiness names a known maintenance state; an unknown hold reason on any operation is refused', async () => {
    captureStoreEvents();
    const replies: Record<string, unknown> = {};
    const fake = fakeNamespace((method) => replies[method]);
    const store = createDurableWorkspaceStore({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });
    const methods = createDurableWorkspaceMethods({ namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT });

    replies.readiness = { status: 'ready', maintenance: 'draining' };
    expect(await store.readiness()).toEqual({ status: 'ready', maintenance: 'draining' });
    replies.readiness = { status: 'held', reason: 'maintenance', maintenance: 'frozen' };
    expect(await store.readiness()).toEqual({ status: 'held', reason: 'maintenance', maintenance: 'frozen' });
    replies.readiness = { status: 'held', reason: 'workspace-uninitialized' };
    expect(await store.readiness()).toEqual({ status: 'held', reason: 'workspace-uninitialized' });
    replies.readiness = { status: 'held', reason: 'workspace-unconfigured' };
    expect(await store.readiness()).toEqual({ status: 'held', reason: 'workspace-unconfigured' });
    for (const reply of [
      { status: 'ready' },
      { status: 'ready', maintenance: 'closed' },
      { status: 'held', reason: 'maintenance', maintenance: 'closed' },
      { status: 'held', reason: 'surprise' },
    ]) {
      replies.readiness = reply;
      expect(await store.readiness()).toEqual({ status: 'unavailable' });
    }

    replies.saveRevision = { status: 'held', reason: 'surprise' };
    expect(await methods.saveRevision({
      actor: ACTOR, projectId: 'p', studyId: 's', expectedRevision: 0, protocol: makeProtocol(), idempotencyKey: 'key-00000000000002', now: T0,
    })).toEqual({ status: 'ambiguous' });
  });
});


describe('v6.5 V8 RPC routing and deploy skew', () => {
  it('routes only V8-bearing inputs to *V8 methods, salts V8 budgets, and fails closed on an old 6.4 DO without calling legacy methods', async () => {
    type Mode = 'new' | 'missing-method' | 'transport-drop';
    let mode: Mode = 'new';
    const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
    const stub = new Proxy({}, {
      get(_target, method: string) {
        return async (input: Record<string, unknown>) => {
          if (method.endsWith('V9')) {
            throw new TypeError(`The RPC receiver does not implement "${method}".`);
          }
          calls.push({ method, input });
          const isV8 = method.endsWith('V8');
          if (isV8 && mode === 'missing-method') {
            throw new TypeError(`The RPC receiver does not implement "${method}".`);
          }
          if (isV8 && mode === 'transport-drop') {
            throw new Error('synthetic transport connection reset');
          }
          switch (method) {
            case 'importInterview':
            case 'importInterviewV8':
              return {
                status: 'imported',
                interview: { id: method === 'importInterviewV8' ? 'v8-iv' : 'legacy-iv', studyId: 's', number: 1, ended: null, completedAt: T0 },
                replayed: false,
              };
            case 'requestReading':
            case 'requestReadingV8':
              return { status: 'accepted', runId: method === 'requestReadingV8' ? 'v8-run' : 'legacy-run', generation: 1 };
            case 'requestCrossCase':
            case 'requestCrossCaseV8':
              return { status: 'accepted', runId: method === 'requestCrossCaseV8' ? 'v8-cc' : 'legacy-cc' };
            case 'reserveExploration':
            case 'reserveExplorationV8': {
              const envelope = input.input as { answer: ExplorationAnswer };
              return { status: 'created', answer: envelope.answer };
            }
            default:
              throw new Error(`unexpected RPC ${method}`);
          }
        };
      },
    });
    const namespace = { getByName: () => stub };
    const config = { namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '' as const, rateLimitSalt: SALT };
    const methods = createDurableWorkspaceMethods(config);
    const store = createDurableWorkspaceStore(config);
    const rawBudgetKey = 'researcher-ai:analysis:person:60:secret-raw-key';
    const budget = { counters: [{ key: rawBudgetKey, maximum: 5, windowSeconds: 60 }] };
    const model = { provider: 'openai', model: 'gpt-6.1-sol' } as const;

    // importInterview: offsetMs 0 or positive routes to importInterviewV8; null/omitted stays on importInterview.
    for (const [turn, expectedMethod, expectedId] of [
      [{ role: 'participant', text: 'a', offsetMs: 0 }, 'importInterviewV8', 'v8-iv'],
      [{ role: 'participant', text: 'a', offsetMs: 5 }, 'importInterviewV8', 'v8-iv'],
      [{ role: 'participant', text: 'a', offsetMs: null }, 'importInterview', 'legacy-iv'],
      [{ role: 'participant', text: 'a' }, 'importInterview', 'legacy-iv'],
    ] as const) {
      calls.length = 0;
      const reply = await methods.importInterview({
        actor: ACTOR, studyId: 's', idempotencyKey: 'import-v8-routing-key-1', language: 'en', turns: [turn], now: T0,
      });
      expect(calls.map((c) => c.method)).toEqual([expectedMethod]);
      expect(reply).toMatchObject({ status: 'imported', interview: { id: expectedId } });
    }

    // requestReading and requestCrossCase routing and budget salting.
    calls.length = 0;
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, model, idempotencyKey: 'read-v8-routing-key-0001', budget, now: T0,
    })).toEqual({ status: 'accepted', runId: 'v8-run', generation: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('requestReadingV8');
    expect(JSON.stringify(calls[0].input)).not.toContain(rawBudgetKey);
    expect((calls[0].input.budget as { counters: Array<{ key: string }> }).counters[0].key)
      .toBe(createHmac('sha256', SALT).update(rawBudgetKey).digest('hex'));

    calls.length = 0;
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, idempotencyKey: 'read-legacy-routing-key-01', budget, now: T0,
    })).toMatchObject({ runId: 'legacy-run' });
    expect(calls.map((c) => c.method)).toEqual(['requestReading']);

    const baseCc = { actor: ACTOR, studyId: 's', interviewIds: ['i'], idempotencyKey: 'cc-v8-routing-key-00001', budget, now: T0 };
    for (const extra of [
      { groups: [{ id: 'g1', label: 'G1', interviewIds: ['i'] }, { id: 'g2', label: 'G2', interviewIds: ['j'] }] },
      { readingModel: model },
      { model },
    ]) {
      calls.length = 0;
      expect(await methods.requestCrossCase({ ...baseCc, ...extra })).toEqual({ status: 'accepted', runId: 'v8-cc' });
      expect(calls.map((c) => c.method)).toEqual(['requestCrossCaseV8']);
      expect(JSON.stringify(calls[0].input)).not.toContain(rawBudgetKey);
    }
    calls.length = 0;
    expect(await methods.requestCrossCase(baseCc)).toEqual({ status: 'accepted', runId: 'legacy-cc' });
    expect(calls.map((c) => c.method)).toEqual(['requestCrossCase']);

    // Exploration reserve routing.
    const groupedSelectionAnswer = {
      id: 'answer-v8-skew', studyId: 's', question: 'Compare groups?', createdAt: T0, updatedAt: T0, status: 'running',
      requestFingerprint: 'a'.repeat(64),
      scope: {
        studyId: 's',
        selection: { groups: [{ id: 'g1', label: 'G1', interviewIds: ['i'] }, { id: 'g2', label: 'G2', interviewIds: ['j'] }] },
        sources: [
          { interviewId: 'i', studyRevision: 1, contentHash: '1'.repeat(64) },
          { interviewId: 'j', studyRevision: 1, contentHash: '2'.repeat(64) },
        ],
        totalSaved: 2, selectedCount: 2, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 0,
        sourceFingerprint: 'b'.repeat(64),
      },
    } as unknown as ExplorationAnswer;
    calls.length = 0;
    expect(await store.exploration(ACTOR).reserve({ answer: groupedSelectionAnswer, keyDigest: 'c'.repeat(64), expectedStudyRevision: 1 }))
      .toMatchObject({ status: 'created' });
    expect(calls.map((c) => c.method)).toEqual(['reserveExplorationV8']);

    // Old 6.4 DO missing-method skew: every V8 route fails closed with unavailable and never falls back to legacy write methods.
    calls.length = 0;
    mode = 'missing-method';
    expect(await methods.importInterview({
      actor: ACTOR, studyId: 's', idempotencyKey: 'import-v8-routing-key-2', language: 'en',
      turns: [{ role: 'participant', text: 'a', offsetMs: 100 }], now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, model, idempotencyKey: 'read-v8-routing-key-0002', budget, now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await methods.requestCrossCase({ ...baseCc, idempotencyKey: 'cc-v8-routing-key-00002', model })).toEqual({ status: 'unavailable' });
    expect(await store.exploration(ACTOR).reserve({ answer: groupedSelectionAnswer, keyDigest: 'c'.repeat(64), expectedStudyRevision: 1 }))
      .toEqual({ status: 'unavailable' });
    expect(calls.map((c) => c.method)).toEqual(['importInterviewV8', 'requestReadingV8', 'requestCrossCaseV8', 'reserveExplorationV8']);

    // Legacy routes still reach an old 6.4 DO that does not have *V8 methods.
    mode = 'new';
    calls.length = 0;
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, idempotencyKey: 'read-legacy-routing-key-02', budget, now: T0,
    })).toMatchObject({ runId: 'legacy-run' });
    expect(calls.map((c) => c.method)).toEqual(['requestReading']);

    // Transport drop on a V8 write is ambiguous (the new DO may have committed).
    mode = 'transport-drop';
    expect(await methods.importInterview({
      actor: ACTOR, studyId: 's', idempotencyKey: 'import-v8-routing-key-3', language: 'en',
      turns: [{ role: 'participant', text: 'a', offsetMs: 100 }], now: T0,
    })).toEqual({ status: 'ambiguous' });
    expect(await methods.requestCrossCase({ ...baseCc, model })).toEqual({ status: 'ambiguous' });
  });

  it('stores and exports V8 records end-to-end through the real DO: timed imports, reading model, groups/lens and grouped exploration with clean backup references', async () => {
    const methods = realMethods();
    const store = realStore();
    expect(await methods.bootstrapOwner({ email: ACTOR.email, now: T0 })).toMatchObject({ status: 'created' });
    const project = await methods.createProject({ actor: ACTOR, name: 'V8 study', now: T0 });
    if (project.status !== 'created') throw new Error(project.status);
    const studyId = crypto.randomUUID();
    expect(await methods.saveRevision({
      actor: ACTOR, projectId: project.project.id, studyId, expectedRevision: 0, protocol: makeProtocol(),
      idempotencyKey: 'v8-e2e-study-save-key-01', now: T0,
    })).toMatchObject({ status: 'saved', revision: 1 });

    const imp1 = await methods.importInterview({
      actor: ACTOR, studyId, idempotencyKey: 'v8-e2e-import-one-0001', language: 'en',
      turns: [{ role: 'participant', text: 'First interview timed words.', offsetMs: 872_000 }], now: T0 + 1,
    });
    const imp2 = await methods.importInterview({
      actor: ACTOR, studyId, idempotencyKey: 'v8-e2e-import-two-0001', language: 'en',
      turns: [{ role: 'participant', text: 'Second interview words here.' }], now: T0 + 2,
    });
    if (imp1.status !== 'imported' || imp2.status !== 'imported') throw new Error('expected imports');
    const iv1 = imp1.interview.id;
    const iv2 = imp2.interview.id;

    // Reading with an explicit model goes through requestReadingV8 and salts its budget on the wire.
    const altModel = { provider: 'openai', model: 'gpt-6.1-sol' } as const;
    const rawBudgetKey = 'researcher-ai:analysis:person:v8-salt-check';
    const reading = await methods.requestReading({
      actor: ACTOR, interviewId: iv1, expectedGeneration: 0, model: altModel,
      idempotencyKey: 'v8-e2e-reading-model-key-1',
      budget: { counters: [{ key: rawBudgetKey, maximum: 10, windowSeconds: 3600 }] },
      now: T0 + 10,
    });
    expect(reading).toMatchObject({ status: 'accepted', generation: 1 });
    const windows = await sql<{ scope_key: string }>('SELECT scope_key FROM budget_windows');
    expect(windows.map((row) => row.scope_key)).toContain(createHmac('sha256', SALT).update(rawBudgetKey).digest('hex'));
    expect(JSON.stringify(windows)).not.toContain(rawBudgetKey);
    const listedReadings = await methods.listReadings({ actor: ACTOR, interviewId: iv1 });
    expect(listedReadings.status === 'readings' && listedReadings.readings.map((row) => row.model)).toEqual([altModel]);

    // Person passages on both interviews let grouped cross-case run without waiting on model readings.
    expect(await methods.addPassage({ actor: ACTOR, interviewId: iv1, span: { turn: 1, start: 0, end: 5 }, code: null, now: T0 + 11 })).toMatchObject({ status: 'added' });
    expect(await methods.addPassage({ actor: ACTOR, interviewId: iv2, span: { turn: 1, start: 0, end: 6 }, code: null, now: T0 + 12 })).toMatchObject({ status: 'added' });
    const groups = [
      { id: 'group-b', label: 'Group B', interviewIds: [iv2] },
      { id: 'group-a', label: 'Group A', interviewIds: [iv1] },
    ];
    const ccModel = { provider: 'claude', model: 'claude-sonnet-5' } as const;
    const lens = { provider: 'gemini', model: 'gemini-3.8-flash' } as const;
    const cc = await methods.requestCrossCase({
      actor: ACTOR, studyId, interviewIds: [iv1, iv2], groups, model: ccModel, readingModel: lens,
      idempotencyKey: 'v8-e2e-crosscase-groups-01',
      budget: { counters: [{ key: 'researcher-ai:aggregate:person:v8', maximum: 10, windowSeconds: 3600 }] },
      now: T0 + 13,
    });
    expect(cc).toMatchObject({ status: 'accepted' });
    // A different active lens on the same cohort is busy (sameInput compares readingModel).
    expect(await methods.requestCrossCase({
      actor: ACTOR, studyId, interviewIds: [iv1, iv2], groups, model: ccModel,
      idempotencyKey: 'v8-e2e-crosscase-busy-0001',
      budget: { counters: [{ key: 'researcher-ai:aggregate:person:v8b', maximum: 10, windowSeconds: 3600 }] },
      now: T0 + 14,
    })).toEqual({ status: 'busy' });

    // Grouped exploration reservation through reserveExplorationV8 before validation.ts carries groups.
    const scope = {
      studyId,
      selection: { groups: [
        { id: 'exp-g1', label: 'Exp G1', interviewIds: [iv1] },
        { id: 'exp-g2', label: 'Exp G2', interviewIds: [iv2] },
      ] },
      sources: [
        { interviewId: iv1, studyRevision: null, contentHash: '1'.repeat(64) },
        { interviewId: iv2, studyRevision: null, contentHash: '2'.repeat(64) },
      ],
      totalSaved: 2, selectedCount: 2, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 0,
      sourceFingerprint: '3'.repeat(64),
    };
    const answer: ExplorationAnswer = {
      id: 'answer-v8-groups-live', studyId, question: 'How do the two groups compare?',
      scope, createdAt: T0 + 20, updatedAt: T0 + 20, status: 'running',
      requestFingerprint: '4'.repeat(64),
    };
    // Invalid groups (an interview outside scope.sources, partial non-covering groups, or untrimmed labels)
    // are refused without a receipt.
    const badGroupAnswer: ExplorationAnswer = {
      ...answer,
      id: 'answer-v8-bad-groups',
      scope: {
        ...scope,
        selection: { groups: [
          { id: 'exp-g1', label: 'Exp G1', interviewIds: [iv1] },
          { id: 'exp-g2', label: 'Exp G2', interviewIds: ['missing-interview-for-exp'] },
        ] },
      },
    };
    const partialGroupAnswer: ExplorationAnswer = {
      ...answer,
      id: 'answer-v8-partial-groups',
      scope: {
        ...scope,
        selection: { groups: [
          { id: 'exp-g1', label: 'Exp G1', interviewIds: [iv1] },
          { id: 'exp-g2', label: 'Exp G2', interviewIds: [iv1] },
        ] },
      },
    };
    const nonCoveringGroupAnswer: ExplorationAnswer = {
      ...answer,
      id: 'answer-v8-noncovering-groups',
      scope: {
        ...scope,
        sources: [
          ...scope.sources,
          { interviewId: 'iv3-extra', studyRevision: null, contentHash: '9'.repeat(64) },
        ],
        totalSaved: 3,
        selectedCount: 3,
        selection: { groups: [
          { id: 'exp-g1', label: 'Exp G1', interviewIds: [iv1] },
          { id: 'exp-g2', label: 'Exp G2', interviewIds: [iv2] },
        ] },
      },
    };
    const untrimmedGroupAnswer: ExplorationAnswer = {
      ...answer,
      id: 'answer-v8-untrimmed-groups',
      scope: {
        ...scope,
        selection: { groups: [
          { id: 'exp-g1', label: ' Exp G1 ', interviewIds: [iv1] },
          { id: 'exp-g2', label: 'Exp G2', interviewIds: [iv2] },
        ] },
      },
    };
    for (const bad of [badGroupAnswer, partialGroupAnswer, nonCoveringGroupAnswer, untrimmedGroupAnswer]) {
      expect(await store.exploration(ACTOR).reserve({
        answer: bad, keyDigest: '6'.repeat(64), expectedStudyRevision: 1,
      })).toEqual({ status: 'unavailable' });
    }

    const reserved = await store.exploration(ACTOR).reserve({
      answer, keyDigest: '5'.repeat(64), expectedStudyRevision: 1,
    });
    expect(reserved).toMatchObject({ status: 'created', answer: { scope: { selection: { groups: scope.selection.groups } } } });

    const completed = await store.exploration(ACTOR).complete({
      studyId,
      answerId: answer.id,
      requestFingerprint: answer.requestFingerprint,
      result: { answer: 'Group comparison summary.', findings: [], limitations: [] },
      execution: { provider: 'openai', requestedModel: 'gpt-6.1-sol', model: 'gpt-6.1-sol-served' },
      now: T0 + 30,
    });
    expect(completed.status).toBe('saved');
    if (completed.status !== 'saved') throw new Error('expected saved');
    expect(completed.answer.scope.selection.groups).toEqual(scope.selection.groups);

    expect(await runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql))).toEqual({});
    const exported = await methods.readExportStudy({ actor: ACTOR, studyId });
    if (exported.status !== 'found') throw new Error('expected found export');
    expect(exported.explorations).toHaveLength(1);
    expect(exported.explorations[0].scope.selection.groups).toEqual(scope.selection.groups);
    const exportedInterviews = await methods.readExportInterviews({ actor: ACTOR, studyId, cursor: null, maximum: 10 });
    if (exportedInterviews.status !== 'page') throw new Error('expected page');
    expect(exportedInterviews.items[0].transcript.kind).toBe('imported');
    if (exportedInterviews.items[0].transcript.kind === 'imported') {
      expect(exportedInterviews.items[0].transcript.turns[0].offsetMs).toBe(872_000);
    }
  });

  it('returns invalid without throwing on non-array or null-element importInterview turns', async () => {
    const methods = realMethods();
    expect(await methods.bootstrapOwner({ email: ACTOR.email, now: T0 })).toMatchObject({ status: 'created' });
    const project = await methods.createProject({ actor: ACTOR, name: 'Malformed import', now: T0 });
    if (project.status !== 'created') throw new Error(project.status);
    const studyId = crypto.randomUUID();
    expect(await methods.saveRevision({
      actor: ACTOR, projectId: project.project.id, studyId, expectedRevision: 0, protocol: makeProtocol(),
      idempotencyKey: 'malformed-import-study-01', now: T0,
    })).toMatchObject({ status: 'saved', revision: 1 });

    for (const badTurns of ['not-an-array', null, [null]]) {
      expect(await methods.importInterview({
        actor: ACTOR,
        studyId,
        idempotencyKey: `malformed-import-turns-${String(badTurns)}`,
        language: 'en',
        turns: badTurns as never,
        now: T0 + 1,
      })).toEqual({ status: 'invalid' });
    }
  });
});


describe('v6.6 saveRevisionV8 and admitSpeech client skew', () => {
  const v8OnlyProtocols = () => [
    makeProtocol({ voice: 'provider' }),
    makeProtocol({ interviewerVoice: 'provider' }),
    makeProtocol({ interviewerVoice: 'device' }),
    makeProtocol({
      stimulus: {
        title: 'Observed flow',
        task: 'Complete step 1',
        source: { kind: 'html', stimulusId: 'stim-v8-flow', sha256: 'b'.repeat(64), observeInteractions: true },
      },
    }),
  ];

  const v9Protocols = () => [
    makeProtocol({ conversationReasoning: 'high' }),
    makeProtocol({
      conversationReasoning: 'low',
      models: {
        ...makeProtocol().models,
        interview: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' },
      },
    }),
    makeProtocol({
      models: {
        ...makeProtocol().models,
        reading: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'xhigh' },
      },
    }),
  ];

  const clientOver = (namespace: unknown) =>
    createDurableWorkspaceMethods({
      namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT,
    });

  it('routes V9 and V8 saves through saveRevisionV9 -> saveRevisionV8 and fails closed on older DOs without calling legacy writers', async () => {
    for (const style of ['throws-missing' as const, 'absent-method' as const]) {
      for (const protocol of v8OnlyProtocols()) {
        const calls: string[] = [];
        const old65Target: Record<string, unknown> = {
          saveRevision: async () => { calls.push('saveRevision'); return { status: 'saved', revision: 2 }; },
          saveRevisionV7: async () => { calls.push('saveRevisionV7'); return { status: 'saved', revision: 2 }; },
        };
        const target = style === 'throws-missing'
          ? new Proxy(old65Target, {
              get(obj, method: string) {
                if (method in obj) return obj[method];
                return async () => {
                  calls.push(method);
                  throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
                };
              },
            })
          : old65Target;
        const methods = clientOver({ getByName: () => target });

        expect(await methods.saveRevision({
          actor: ACTOR, studyId: 's', expectedRevision: 1, protocol, idempotencyKey: 'v8-skew-save-key-000001', now: T0,
        })).toEqual({ status: 'unavailable' });
        expect(calls).toEqual(style === 'throws-missing' ? ['saveRevisionV9', 'saveRevisionV8'] : []);
      }

      for (const protocol of v9Protocols()) {
        const calls: string[] = [];
        const old66Target: Record<string, unknown> = {
          saveRevision: async () => { calls.push('saveRevision'); return { status: 'saved', revision: 2 }; },
          saveRevisionV7: async () => { calls.push('saveRevisionV7'); return { status: 'saved', revision: 2 }; },
          saveRevisionV8: async () => { calls.push('saveRevisionV8'); return { status: 'saved', revision: 2 }; },
        };
        const target = style === 'throws-missing'
          ? new Proxy(old66Target, {
              get(obj, method: string) {
                if (method in obj) return obj[method];
                return async () => {
                  calls.push(method);
                  throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
                };
              },
            })
          : old66Target;
        const methods = clientOver({ getByName: () => target });

        expect(await methods.saveRevision({
          actor: ACTOR, studyId: 's', expectedRevision: 1, protocol, idempotencyKey: 'v9-skew-save-key-000001', now: T0,
        })).toEqual({ status: 'unavailable' });
        // Fails closed immediately on missing saveRevisionV9 without calling saveRevisionV8!
        expect(calls).toEqual(style === 'throws-missing' ? ['saveRevisionV9'] : []);
      }
    }
  });

  it('falls back through saveRevisionV9 -> saveRevisionV8 -> saveRevision/saveRevisionV7 only on missing-method and maps transport drop to ambiguous without fallback', async () => {
    const calls: string[] = [];
    let dropV9Transport = false;
    const target = new Proxy({}, {
      get(_obj, method: string) {
        return async () => {
          calls.push(method);
          if (method === 'saveRevisionV9') {
            if (dropV9Transport) throw new Error('synthetic network connection reset');
            throw new TypeError('The RPC receiver does not implement the method "saveRevisionV9".');
          }
          if (method === 'saveRevisionV8') {
            throw new TypeError('The RPC receiver does not implement the method "saveRevisionV8".');
          }
          if (method === 'saveRevision' || method === 'saveRevisionV7') return { status: 'saved', revision: 2 };
          throw new TypeError(`Unexpected method ${method}`);
        };
      },
    });
    const methods = clientOver({ getByName: () => target });

    expect(await methods.saveRevision({
      actor: ACTOR, studyId: 's', expectedRevision: 1, protocol: makeProtocol(), idempotencyKey: 'plain-save-key-00000001', now: T0,
    })).toEqual({ status: 'saved', revision: 2 });
    expect(calls).toEqual(['saveRevisionV9', 'saveRevisionV8', 'saveRevision']);

    calls.length = 0;
    expect(await methods.saveRevision({
      actor: ACTOR, studyId: 's', expectedRevision: 1, protocol: makeProtocol({ interviewerVoice: 'off' }),
      idempotencyKey: 'voice-off-save-key-000001', now: T0,
    })).toEqual({ status: 'saved', revision: 2 });
    expect(calls).toEqual(['saveRevisionV9', 'saveRevisionV8', 'saveRevision']);

    calls.length = 0;
    expect(await methods.saveRevision({
      actor: ACTOR,
      studyId: 's',
      expectedRevision: 1,
      protocol: makeProtocol({
        stimulus: {
          title: 'Plain html flow', task: 'Try it', source: { kind: 'html', stimulusId: 'stim-1', sha256: 'c'.repeat(64), observeInteractions: false },
        },
      }),
      idempotencyKey: 'html-v7-save-key-0000001',
      now: T0,
    })).toEqual({ status: 'saved', revision: 2 });
    expect(calls).toEqual(['saveRevisionV9', 'saveRevisionV8', 'saveRevisionV7']);

    // Transport error on saveRevisionV9 -> ambiguous without falling back, even for a plain save.
    calls.length = 0;
    dropV9Transport = true;
    expect(await methods.saveRevision({
      actor: ACTOR, studyId: 's', expectedRevision: 1, protocol: makeProtocol({ voice: 'provider' }),
      idempotencyKey: 'v8-drop-save-key-00000001', now: T0,
    })).toEqual({ status: 'ambiguous' });
    expect(calls).toEqual(['saveRevisionV9']);

    calls.length = 0;
    expect(await methods.saveRevision({
      actor: ACTOR, studyId: 's', expectedRevision: 1, protocol: makeProtocol(),
      idempotencyKey: 'non-v8-drop-save-key-0001', now: T0,
    })).toEqual({ status: 'ambiguous' });
    expect(calls).toEqual(['saveRevisionV9']);
  });

  it('passes through a DO unavailable reply on saveRevisionV9 without mapping to ambiguous or falling back', async () => {
    const fake = fakeNamespace(() => ({ status: 'unavailable' }));
    const methods = createDurableWorkspaceMethods({
      namespace: fake.namespace, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: SALT,
    });
    expect(await methods.saveRevision({
      actor: ACTOR, studyId: 's', expectedRevision: 1, protocol: makeProtocol(), idempotencyKey: 'held-save-key-000000001', now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(fake.calls.map((call) => call.method)).toEqual(['saveRevisionV9']);
  });

  it('routes saveInterviewProtocol, saveAnalysisProtocol, requestReading, and requestCrossCase through *V9 first and fails closed on old DO only when non-legacy efforts are present', async () => {
    type Mode = 'v9' | 'old-v8' | 'transport-drop';
    let mode: Mode = 'v9';
    const calls: string[] = [];
    const stub = new Proxy({}, {
      get(_obj, method: string) {
        return async () => {
          calls.push(method);
          if (method.endsWith('V9')) {
            if (mode === 'transport-drop') throw new Error('network reset');
            if (mode === 'old-v8') throw new TypeError(`The RPC receiver does not implement "${method}".`);
          }
          if (method === 'saveInterviewProtocolV9' || method === 'saveInterviewProtocol') {
            return { status: 'saved', revision: 2, current: { studyId: 's', revision: 2, createdAt: T0, createdBy: { by: 'p1' }, protocol: makeProtocol() }, people: [] };
          }
          if (method === 'saveAnalysisProtocolV9' || method === 'saveAnalysisProtocol') {
            return { status: 'saved', revision: 2, current: { studyId: 's', revision: 2, createdAt: T0, createdBy: { by: 'p1' }, protocol: makeProtocol() }, people: [] };
          }
          if (method === 'requestReadingV9' || method === 'requestReadingV8' || method === 'requestReading') {
            return { status: 'accepted', runId: `${method}-run`, generation: 1 };
          }
          if (method === 'requestCrossCaseV9' || method === 'requestCrossCaseV8' || method === 'requestCrossCase') {
            return { status: 'accepted', runId: `${method}-cc` };
          }
          throw new Error(`unexpected ${method}`);
        };
      },
    });
    const methods = clientOver({ getByName: () => stub });
    const proto = makeProtocol();
    const budget = { counters: [{ key: 'researcher-ai:analysis:person:60:k', maximum: 5, windowSeconds: 60 }] };
    const ipBase = {
      guide: proto.guide,
      instructions: proto.instructions,
      languages: proto.languages,
      consent: proto.consent,
      thankYou: proto.thankYou,
      voice: proto.voice,
      unfinished: proto.unfinished,
      model: { ...proto.models.interview, effort: 'low' as const },
      conversationReasoning: 'low' as const,
    };
    const apBase = {
      reading: proto.reading,
      models: {
        reading: { ...proto.models.reading, effort: 'medium' as const },
        crossCase: { ...proto.models.crossCase, effort: 'medium' as const },
        explore: { ...proto.models.explore, effort: 'medium' as const },
      },
    };

    // 1. Against V9 DO: all four go directly to *V9.
    expect(await methods.saveInterviewProtocol({
      actor: ACTOR, studyId: 's', base: ipBase, interview: { ...ipBase, conversationReasoning: 'high', model: { ...ipBase.model, effort: 'high' } },
      idempotencyKey: 'ip-v9-direct-key-00001', now: T0,
    })).toMatchObject({ status: 'saved' });
    expect(await methods.saveAnalysisProtocol({
      actor: ACTOR, studyId: 's', base: apBase, analysis: { ...apBase, models: { ...apBase.models, reading: { ...apBase.models.reading, effort: 'xhigh' } } },
      idempotencyKey: 'ap-v9-direct-key-00001', now: T0,
    })).toMatchObject({ status: 'saved' });
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'high' },
      idempotencyKey: 'rr-v9-direct-key-00001', budget, now: T0,
    })).toEqual({ status: 'accepted', runId: 'requestReadingV9-run', generation: 1 });
    expect(await methods.requestCrossCase({
      actor: ACTOR, studyId: 's', interviewIds: ['i'], model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'max' },
      idempotencyKey: 'cc-v9-direct-key-00001', budget, now: T0,
    })).toEqual({ status: 'accepted', runId: 'requestCrossCaseV9-cc' });
    expect(calls).toEqual(['saveInterviewProtocolV9', 'saveAnalysisProtocolV9', 'requestReadingV9', 'requestCrossCaseV9']);

    // 2. Against old V8 DO: legacy efforts fall back cleanly; non-legacy efforts fail closed with unavailable!
    mode = 'old-v8';
    calls.length = 0;
    expect(await methods.saveInterviewProtocol({
      actor: ACTOR, studyId: 's', base: ipBase, interview: { ...ipBase, conversationReasoning: 'medium', model: { ...ipBase.model, effort: 'medium' } },
      idempotencyKey: 'ip-v8-fallback-key-001', now: T0,
    })).toMatchObject({ status: 'saved' });
    expect(calls).toEqual(['saveInterviewProtocolV9', 'saveInterviewProtocol']);

    calls.length = 0;
    expect(await methods.saveInterviewProtocol({
      actor: ACTOR, studyId: 's', base: ipBase, interview: { ...ipBase, conversationReasoning: 'high', model: { ...ipBase.model, effort: 'high' } },
      idempotencyKey: 'ip-v8-failclosed-key-1', now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(calls).toEqual(['saveInterviewProtocolV9']);

    calls.length = 0;
    expect(await methods.saveAnalysisProtocol({
      actor: ACTOR, studyId: 's', base: apBase, analysis: apBase,
      idempotencyKey: 'ap-v8-fallback-key-001', now: T0,
    })).toMatchObject({ status: 'saved' });
    expect(calls).toEqual(['saveAnalysisProtocolV9', 'saveAnalysisProtocol']);

    calls.length = 0;
    expect(await methods.saveAnalysisProtocol({
      actor: ACTOR, studyId: 's', base: apBase, analysis: { ...apBase, models: { ...apBase.models, explore: { ...apBase.models.explore, effort: 'low' } } },
      idempotencyKey: 'ap-v8-failclosed-key-1', now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(calls).toEqual(['saveAnalysisProtocolV9']);

    calls.length = 0;
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'medium' },
      idempotencyKey: 'rr-v8-fallback-key-001', budget, now: T0,
    })).toEqual({ status: 'accepted', runId: 'requestReadingV8-run', generation: 1 });
    expect(calls).toEqual(['requestReadingV9', 'requestReadingV8']);

    calls.length = 0;
    expect(await methods.requestReading({
      actor: ACTOR, interviewId: 'i', expectedGeneration: 0, model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'none' },
      idempotencyKey: 'rr-v8-failclosed-key-1', budget, now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(calls).toEqual(['requestReadingV9']);

    calls.length = 0;
    expect(await methods.requestCrossCase({
      actor: ACTOR, studyId: 's', interviewIds: ['i'],
      model: { provider: 'openai', model: 'gpt-6.2-sol', effort: 'medium' },
      readingModel: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' },
      idempotencyKey: 'cc-v8-fallback-key-001', budget, now: T0,
    })).toEqual({ status: 'accepted', runId: 'requestCrossCaseV8-cc' });
    expect(calls).toEqual(['requestCrossCaseV9', 'requestCrossCaseV8']);

    calls.length = 0;
    expect(await methods.requestCrossCase({
      actor: ACTOR, studyId: 's', interviewIds: ['i'],
      readingModel: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
      idempotencyKey: 'cc-v8-failclosed-key-1', budget, now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(calls).toEqual(['requestCrossCaseV9']);

    // 3. Transport drop on *V9 returns ambiguous without falling back.
    mode = 'transport-drop';
    calls.length = 0;
    expect(await methods.saveInterviewProtocol({
      actor: ACTOR, studyId: 's', base: ipBase, interview: ipBase, idempotencyKey: 'ip-drop-key-0000000001', now: T0,
    })).toEqual({ status: 'ambiguous' });
    expect(calls).toEqual(['saveInterviewProtocolV9']);
  });

  it('salts admitSpeech budget keys and keeps replies inside admitSpeech closed union', async () => {
    const rawKey = 'rate-limit:speak:session:secret-session-value';
    const calls: Array<{ method: string; input: unknown }> = [];
    let nextReply: unknown = { status: 'admitted', text: 'Exact interviewer words.', language: 'fr', interviewProvider: 'claude' };
    const namespace = {
      getByName() {
        return new Proxy({}, {
          get(_target, method: string) {
            return async (input: unknown) => {
              calls.push({ method, input });
              if (nextReply instanceof Error) throw nextReply;
              return nextReply;
            };
          },
        });
      },
    };
    const methods = clientOver(namespace);

    expect(await methods.admitSpeech({
      sessionDigest: 'd'.repeat(64), turnSeq: 3, budget: { counters: [{ key: rawKey, maximum: 10, windowSeconds: 3600 }] }, now: T0,
    })).toEqual({ status: 'admitted', text: 'Exact interviewer words.', language: 'fr', interviewProvider: 'claude' });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('admitSpeech');
    const sent = calls[0].input as { turnSeq: number; now: number; budget: { counters: Array<{ key: string }> } };
    expect(sent.turnSeq).toBe(3);
    expect(sent.now).toBe(T0);
    expect(sent.budget.counters[0].key).toBe(createHmac('sha256', SALT).update(rawKey).digest('hex'));
    expect(JSON.stringify(sent)).not.toContain(rawKey);

    for (const reply of [
      { status: 'not-offered' },
      { status: 'ended' },
      { status: 'not-found' },
      { status: 'limited', retryAfterSeconds: 45 },
      { status: 'unavailable' },
    ]) {
      nextReply = reply;
      expect(await methods.admitSpeech({
        sessionDigest: 'd'.repeat(64), turnSeq: 1, budget: { counters: [{ key: rawKey, maximum: 10, windowSeconds: 3600 }] }, now: T0,
      })).toEqual(reply);
    }

    nextReply = { status: 'surprise' };
    expect(await methods.admitSpeech({
      sessionDigest: 'd'.repeat(64), turnSeq: 1, budget: { counters: [{ key: rawKey, maximum: 10, windowSeconds: 3600 }] }, now: T0,
    })).toEqual({ status: 'ambiguous' });

    nextReply = new Error('synthetic transport drop');
    expect(await methods.admitSpeech({
      sessionDigest: 'd'.repeat(64), turnSeq: 1, budget: { counters: [{ key: rawKey, maximum: 10, windowSeconds: 3600 }] }, now: T0,
    })).toEqual({ status: 'ambiguous' });
  });

  it('sends v8: true and salted budget keys on admitTranscription so rolling-deploy skew guards provider voice', async () => {
    const rawKey = 'rate-limit:transcribe:session:secret-session-value';
    const calls: Array<{ method: string; input: unknown }> = [];
    const namespace = {
      getByName() {
        return new Proxy({}, {
          get(_target, method: string) {
            return async (input: unknown) => {
              calls.push({ method, input });
              return { status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini' };
            };
          },
        });
      },
    };
    const methods = clientOver(namespace);

    expect(await methods.admitTranscription({
      sessionDigest: 'e'.repeat(64),
      budget: { counters: [{ key: rawKey, maximum: 5, windowSeconds: 3600 }] },
      now: T0,
    })).toEqual({ status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini' });

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('admitTranscription');
    const sent = calls[0].input as { v8?: boolean; budget: { counters: Array<{ key: string }> } };
    expect(sent.v8).toBe(true);
    expect(sent.budget.counters[0].key).toBe(createHmac('sha256', SALT).update(rawKey).digest('hex'));
    expect(JSON.stringify(sent)).not.toContain(rawKey);
  });
});
