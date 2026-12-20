// The 6.0 methods at the object boundary: each one is on the object behind
// the same hold as the 5.x ones, a researcher method is authorized before its
// step runs, and a step replies `unavailable` until its owning slice builds
// it. The client keeps from the object what it must not see (a link's code, a
// budget's key) and gives a lost write as `ambiguous`.
import { beforeEach, describe, expect, it } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { createHash, createHmac } from 'node:crypto';
import { METHOD_WRITES, type MethodName } from '../../src/lib/storage/methods';
import { createDurableWorkspaceMethods, mintParticipantLinkCode } from '../../src/lib/storage/durableObject';
import { METHOD_ACTIONS } from '../../cloudflare/workspace/access';
import { testEnv, workspaceStub } from './helpers';
import { T0 } from './fixtures';
import { protocol } from './conversationFixtures';
import {
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
} from '../../src/lib/protocol/slices';
import { NIGHT, OWNER, seedInstallation } from './peopleFixtures';

beforeEach(async () => {
  await reset();
});

const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';
const actor = { kind: 'person', email: 'ada@example.test' } as const;
const METHODS = Object.keys(METHOD_WRITES) as MethodName[];

/** One input that names every target kind a method authorizes against; no step reads more until it is built. */
const LOOSE = {
  actor, studyId: 's', projectId: 'p', interviewId: 'i', linkId: 'l', memoId: 'm', sessionDigest: 'd',
  target: { kind: 'passage', passageId: 'x' }, now: T0,
} as never;

/** What a researcher method tells an email the installation does not know: nothing of any project, and nobody about itself. */
function toSomeoneUnknown(method: MethodName): unknown {
  if (method === 'whoAmI') return { status: 'unknown' };
  if (method === 'listProjects') return { status: 'projects', projects: [] };
  return { status: 'not-found' };
}

function call(stub: unknown, method: MethodName): Promise<{ status: string }> {
  return (stub as Record<string, (input: unknown) => Promise<{ status: string }>>)[method](LOOSE);
}

describe('the 6.0 methods on the object', () => {
  it('every method is held, before anything else, on an object that is not this workspace', async () => {
    const other = testEnv.WORKSPACE_STORE.getByName('not-this-workspace');
    for (const method of METHODS) {
      expect({ method, reply: await call(other, method) })
        .toEqual({ method, reply: { status: 'held', reason: 'workspace-identity-mismatch' } });
    }
  });

  it('a researcher method refuses a person the installation does not know before its step runs; the rest reply unavailable until built', async () => {
    const stub = workspaceStub();
    // Built: the loose input names no email, no link and no session.
    const built: MethodName[] = [
      'bootstrapOwner', 'enterLink', 'startSession', 'beginTurn', 'finishSession', 'leaveSession', 'sessionState',
      'readParticipantStimulus', 'admitTranscription', 'admitSpeech',
      'claimRun', 'startRun', 'settleRun',
    ];
    for (const method of METHODS) {
      const open = built.includes(method) ? { status: 'invalid' } : { status: 'unavailable' };
      const reply = method in METHOD_ACTIONS ? toSomeoneUnknown(method) : open;
      expect({ method, reply: await call(stub, method) }).toEqual({ method, reply });
    }
  });

  it('an input that names no target is invalid before anyone is authorized, not a throw', async () => {
    const stub = workspaceStub() as unknown as Record<string, (input: unknown) => Promise<{ status: string }>>;
    expect(await stub.setDecision({ actor, target: null, change: null, expectedVersion: 0, now: T0 })).toEqual({ status: 'invalid' });
    expect(await stub.readStudy({ actor, studyId: 7 })).toEqual({ status: 'invalid' });
    expect(await stub.deleteProject({ actor, projectId: '', now: T0 })).toEqual({ status: 'invalid' });
    expect(await stub.listMembers(null)).toEqual({ status: 'invalid' });
  });

  it('a frozen workspace holds every researcher write and still answers every researcher read', async () => {
    const stub = workspaceStub();
    await call(stub, 'listProjects');
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE workspace_meta SET maintenance_state = 'frozen'`);
    });
    for (const method of Object.keys(METHOD_ACTIONS) as MethodName[]) {
      expect({ method, reply: await call(stub, method) }).toEqual({
        method,
        reply: METHOD_WRITES[method] ? { status: 'held', reason: 'maintenance' } : toSomeoneUnknown(method),
      });
    }
  });
});

type Call = { method: string; input: Record<string, unknown> };

function scripted(answer: (method: string, input: Record<string, unknown>) => unknown) {
  const calls: Call[] = [];
  const stub = new Proxy({}, {
    get: (_target, method: string) => async (input: Record<string, unknown>) => {
      calls.push({ method, input });
      return answer(method, input);
    },
  });
  const methods = createDurableWorkspaceMethods({
    namespace: { getByName: () => stub } as never,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: SALT,
  });
  return { methods, calls };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('the 6.0 storage client', () => {
  it('gives a lost write as ambiguous and a lost read as unavailable, thrown or outside the reply table', async () => {
    const thrown = scripted(() => { throw new Error('reset'); });
    expect(await thrown.methods.saveRevision(LOOSE)).toEqual({ status: 'ambiguous' });
    expect(await thrown.methods.readStudy(LOOSE)).toEqual({ status: 'unavailable' });

    const foreign = scripted(() => ({ status: 'dispatch' }));
    expect(await foreign.methods.beginTurn(LOOSE)).toEqual({ status: 'ambiguous' });
    expect(await foreign.methods.sessionState(LOOSE)).toEqual({ status: 'unavailable' });

    const unknownHold = scripted(() => ({ status: 'held', reason: 'tea-break' }));
    expect(await unknownHold.methods.listStudies(LOOSE)).toEqual({ status: 'unavailable' });
  });

  it('a new link reaches the object as the digest of its code, and the code comes back only to the caller', async () => {
    let collisions = 1;
    const { methods, calls } = scripted((_method, input) => {
      if (collisions-- > 0) return { status: 'id-collision' };
      return { status: 'created', link: { id: input.linkId, studyId: 's', label: 'Spring', createdAt: T0, expiresAt: null, revokedAt: null } };
    });
    const reply = await methods.createLink({ actor, studyId: 's', label: 'Spring', expiresAt: null, now: T0 });

    expect(reply.status).toBe('created');
    const { code, link } = reply as Extract<typeof reply, { status: 'created' }>;
    expect(calls).toHaveLength(2);
    expect(calls[0].input.linkId).not.toBe(calls[1].input.linkId);
    expect(link.id).toBe(sha256(code));
    expect(calls[1].input).toEqual({ actor, studyId: 's', label: 'Spring', expiresAt: null, now: T0, linkId: sha256(code) });
  });

  it('entering a link sends its digest, and a malformed code is not found without a call', async () => {
    const { methods, calls } = scripted(() => ({ status: 'revoked' }));
    expect(await methods.enterLink({ code: 'not a code', now: T0, presentedSessions: [] })).toEqual({ status: 'not-found' });
    expect(calls).toEqual([]);

    const code = mintParticipantLinkCode();
    expect(await methods.enterLink({ code, now: T0, presentedSessions: ['d1'] })).toEqual({ status: 'revoked' });
    expect(calls).toEqual([{ method: 'enterLink', input: { linkId: sha256(code), now: T0, presentedSessions: ['d1'] } }]);
  });

  it('a budget reaches the object with each key salted, never as the key itself', async () => {
    const { methods, calls } = scripted(() => ({ status: 'limited', retryAfterSeconds: 30 }));
    const counters = [{ key: 'participant:203.0.113.9', maximum: 20, windowSeconds: 60 }];
    expect(await methods.beginTurn({ sessionDigest: 'd', request: { kind: 'opening' }, budget: { counters }, now: T0 }))
      .toEqual({ status: 'limited', retryAfterSeconds: 30 });
    expect(calls[0].input.budget).toEqual({
      counters: [{ key: createHmac('sha256', SALT).update(counters[0].key).digest('hex'), maximum: 20, windowSeconds: 60 }],
    });
  });

  it('accepts advancing continuation cursors and refuses a stuck or malformed page reply as unavailable', async () => {
    const valid = scripted((_method, input) => ({
      status: 'interviews',
      interviews: [],
      ...(input.cursor ? {} : { nextCursor: '500' }),
    }));
    expect(await valid.methods.listInterviews({ actor, studyId: 's' }))
      .toEqual({ status: 'interviews', interviews: [], nextCursor: '500' });
    expect(await valid.methods.listInterviews({ actor, studyId: 's', cursor: '500' }))
      .toEqual({ status: 'interviews', interviews: [] });

    const stuck = scripted(() => ({ status: 'interviews', interviews: [], nextCursor: '500' }));
    expect(await stuck.methods.listInterviews({ actor, studyId: 's', cursor: '500' }))
      .toEqual({ status: 'unavailable' });

    const nonArray = scripted(() => ({ status: 'links', links: 'bad' }));
    expect(await nonArray.methods.listLinks({ actor, studyId: 's', now: T0 }))
      .toEqual({ status: 'unavailable' });

    // Deploy skew: an older Durable Object omitting `people`, `revision` or `link` normalizes `people` to `[]` and `revision`/`link` to `null`.
    const oldDoRead = scripted((_method, input) => {
      if ('number' in input) {
        return {
          status: 'found',
          interview: { id: 'iv-1', studyId: 's', number: 1, ended: null, completedAt: T0 },
          transcript: { kind: 'turns', revision: 1, language: 'en', turns: [] },
        };
      }
      return {
        status: 'interviews',
        interviews: [{ id: 'iv-1', studyId: 's', number: 1, ended: null, completedAt: T0 }],
      };
    });
    expect(await oldDoRead.methods.readInterview({ actor, studyId: 's', number: 1 })).toEqual({
      status: 'found',
      interview: { id: 'iv-1', studyId: 's', number: 1, ended: null, completedAt: T0, revision: null, link: null },
      transcript: { kind: 'turns', revision: 1, language: 'en', turns: [] },
      people: [],
    });
    expect(await oldDoRead.methods.listInterviews({ actor, studyId: 's' })).toEqual({
      status: 'interviews',
      interviews: [{ id: 'iv-1', studyId: 's', number: 1, ended: null, completedAt: T0, revision: null, link: null }],
    });
    const oldDoReadings = scripted(() => ({
      status: 'readings',
      readings: [{
        id: 'rd-1', interviewId: 'i', runId: 'run-1', summary: 'S', generation: 1, specRevision: 1, state: 'complete',
        execution: null, completedAt: T0,
      }],
      passages: [], decisions: [], people: [],
    }));
    expect(await oldDoReadings.methods.listReadings({ actor, interviewId: 'i' })).toEqual({
      status: 'readings',
      readings: [{
        id: 'rd-1', interviewId: 'i', runId: 'run-1', summary: 'S', generation: 1, specRevision: 1, state: 'complete',
        model: undefined, execution: null, completedAt: T0,
      }],
      passages: [], decisions: [], people: [],
    });

    // Deploy skew: missing 6.10 scoped protocol RPCs on an older DO map deterministically to `unavailable` (never `ambiguous`).
    const oldDoMissingScoped = createDurableWorkspaceMethods({
      namespace: { getByName: () => ({}) },
      workspaceId: 'ws',
      jurisdiction: '',
      rateLimitSalt: SALT,
    });
    const sampleProto = protocol();
    expect(await oldDoMissingScoped.createStudy({
      actor,
      projectId: 'p',
      studyId: 's',
      name: 'Study',
      idempotencyKey: 'key-0000000000000001',
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await oldDoMissingScoped.saveStudyFraming({
      actor,
      studyId: 's',
      base: extractStudyFraming(sampleProto),
      framing: extractStudyFraming(sampleProto),
      idempotencyKey: 'key-0000000000000002',
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await oldDoMissingScoped.saveInterviewProtocol({
      actor,
      studyId: 's',
      base: extractInterviewProtocol(sampleProto),
      interview: extractInterviewProtocol(sampleProto),
      idempotencyKey: 'key-0000000000000003',
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await oldDoMissingScoped.saveAnalysisProtocol({
      actor,
      studyId: 's',
      base: extractAnalysisProtocol(sampleProto),
      analysis: extractAnalysisProtocol(sampleProto),
      idempotencyKey: 'key-0000000000000004',
      now: T0,
    })).toEqual({ status: 'unavailable' });
  });

  it('round-trips study creation, minted participant links, link entry and link listing against the real WorkspaceStore', async () => {
    await seedInstallation();
    const methods = createDurableWorkspaceMethods({
      namespace: testEnv.WORKSPACE_STORE as never,
      workspaceId: testEnv.WORKSPACE_ID,
      jurisdiction: '',
      rateLimitSalt: SALT,
    });

    const studyId = crypto.randomUUID();
    expect(await methods.saveRevision({
      actor: OWNER,
      studyId,
      projectId: NIGHT,
      expectedRevision: 0,
      protocol: protocol({ name: 'Round-trip study' }),
      idempotencyKey: crypto.randomUUID(),
      now: T0,
    })).toEqual({ status: 'saved', revision: 1 });

    const created = await methods.createLink({ actor: OWNER, studyId, label: 'Field cohort', expiresAt: null, now: T0 });
    expect(created.status).toBe('created');
    if (created.status !== 'created') return;
    expect(created.link.id).toBe(sha256(created.code));

    const offered = await methods.enterLink({ code: created.code, now: T0 + 1_000, presentedSessions: [] });
    expect(offered.status).toBe('offered');

    const listed = await methods.listLinks({ actor: OWNER, studyId, now: T0 + 2_000 });
    expect(listed).toEqual({
      status: 'links',
      links: [{ ...created.link, interviews: 0 }],
    });
  });
});
