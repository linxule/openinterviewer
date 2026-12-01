import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset } from 'cloudflare:test';
import { createHmac } from 'node:crypto';
import {
  createDurableWorkspaceMethods,
  createDurableWorkspaceStore,
  mintParticipantLinkCode,
} from '../../src/lib/storage/durableObject';
import { makeProtocol } from '../fixtures/protocol';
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
