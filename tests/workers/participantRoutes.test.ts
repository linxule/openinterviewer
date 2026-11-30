// The participant routes against the real WorkspaceStore object. Unlike the
// unit tier's scripted fake, every RPC here crosses the real Durable Object
// client into the production object on local SQLite, so the tests fail when a
// route's request drifts from what the object accepts (frozen inputs, consent
// binding, link and job identifiers, rate-plan keys). Only the provider
// factory, `after()` and the researcher's cookie store are doubles; no
// provider request is ever made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset } from 'cloudflare:test';

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  })),
}));

// Page-only redirects (researcherAccess.ts); the React client bundle behind
// next/navigation does not load outside Next.
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

const afterMock = vi.hoisted(() => vi.fn());
vi.mock('next/server', async (importOriginal) => ({
  ...await importOriginal<typeof import('next/server')>(),
  after: afterMock,
}));

const providerFactory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/providers', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/providers')>(),
  getInterviewProvider: providerFactory,
}));

import { GET as exchangeGET, POST as generateLinkPOST } from '../../src/app/api/generate-link/route';
import { DELETE as linksDELETE } from '../../src/app/api/studies/[id]/participant-links/route';
import { POST as consentPOST } from '../../src/app/api/consent/route';
import { POST as greetingPOST } from '../../src/app/api/greeting/route';
import { POST as interviewPOST } from '../../src/app/api/interview/route';
import { POST as savePOST } from '../../src/app/api/interviews/save/route';
import { PUT as studyPUT } from '../../src/app/api/studies/[id]/route';
import { createSessionToken, PARTICIPANT_SESSION_HEADER_NAME, SESSION_COOKIE_NAME } from '../../src/lib/auth';
import { DEFAULT_MODEL_BY_PROVIDER } from '../../src/lib/providerRegistry';
import { WORKER_INVOCATION_ACCESSOR, type WorkerInvocation } from '../../src/lib/runtime/workerInvocation';
import { alarmAt, createStudy, DAY, setMaintenance, sha256Hex, sql, T0, testEnv } from './fixtures';

const ADMIN_PASSWORD = 'synthetic-admin-password-0123456789';
const ORIGIN = String(testEnv.APP_BASE_URL);
// The study's explicit model; deliberately not the provider default.
const STUDY_MODEL = 'gpt-6.1-sol';

const runtime = globalThis as unknown as Record<symbol, unknown>;

const provider = {
  getInterviewGreeting: vi.fn(async () => 'A synthetic greeting.'),
  generateInterviewResponse: vi.fn(async () => ({
    message: 'A synthetic follow-up.',
    questionAddressed: null,
    phaseTransition: null,
    profileUpdates: [],
    shouldConclude: false,
  })),
};

const history = [
  { id: 'm1', role: 'ai', content: 'What was onboarding like?', timestamp: T0 - 2_000 },
  { id: 'm2', role: 'user', content: 'A synthetic answer.', timestamp: T0 - 1_000 },
];
const interviewBody = {
  history,
  participantProfile: null,
  questionProgress: { questionsAsked: [], total: 1, currentPhase: 'background', isComplete: false },
  currentContext: '',
};
const saveBody = (studyId: string) => ({
  id: 'browser-id',
  studyId,
  transcript: history,
  participantProfile: null,
  behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
  createdAt: T0 - DAY,
});

beforeEach(async () => {
  await reset();
  cookieJar.clear();
  // Jobs committed by a save are due at T0, far ahead of real time, so the
  // object's alarm never dispatches one to the Queue during a run.
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.stubEnv('ADMIN_PASSWORD', ADMIN_PASSWORD);
  const invocation: WorkerInvocation = {
    env: { ...testEnv, ADMIN_PASSWORD },
    identity: { kind: 'address', address: '203.0.113.7' },
  };
  runtime[WORKER_INVOCATION_ACCESSOR] = () => invocation;
  providerFactory.mockReturnValue(provider);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  delete runtime[WORKER_INVOCATION_ACCESSOR];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  afterMock.mockReset();
  providerFactory.mockReset();
});

async function researcherRequest(url: string, method: string, body?: unknown): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type Session = { cookie: string; handle: string };

function participantRequest(path: string, session: Session, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: session.cookie,
      [PARTICIPANT_SESSION_HEADER_NAME]: session.handle,
    },
    body: JSON.stringify(body),
  });
}

async function mintLink(studyId: string): Promise<Response> {
  // A request host that is not the deployment origin: the URL must still use APP_BASE_URL.
  return generateLinkPOST(await researcherRequest('https://attacker.invalid/api/generate-link', 'POST', {
    studyConfig: { id: studyId },
  }));
}

async function exchange(code: string): Promise<{ response: Response; session: Session | null }> {
  const response = await exchangeGET(new Request(`${ORIGIN}/api/generate-link?token=${code}`));
  const setCookie = response.headers.get('set-cookie');
  if (response.status !== 200 || !setCookie) return { response, session: null };
  const body = await response.clone().json() as { data: { sessionHandle: string } };
  return {
    response,
    session: { cookie: setCookie.split(';')[0], handle: body.data.sessionHandle },
  };
}

function consentBody(studyId: string) {
  return { studyId };
}

async function heldParticipantResponses(session: Session, studyId: string) {
  const responses = {
    consent: await consentPOST(participantRequest('/api/consent', session, consentBody(studyId))),
    greeting: await greetingPOST(participantRequest('/api/greeting', session, {})),
    interview: await interviewPOST(participantRequest('/api/interview', session, interviewBody)),
    save: await savePOST(participantRequest('/api/interviews/save', session, saveBody(studyId))),
  };
  const out: Record<string, { status: number; body: unknown }> = {};
  for (const [route, response] of Object.entries(responses)) {
    expect(response.headers.get('cache-control'), route).toBe('no-store');
    out[route] = { status: response.status, body: await response.json() };
  }
  return out;
}

describe('participant routes against the real WorkspaceStore', () => {
  it('link, exchange, consent, greeting, interview and save commit one interview with its initial job; a replay is a duplicate', async () => {
    expect(DEFAULT_MODEL_BY_PROVIDER.openai).not.toBe(STUDY_MODEL);
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });

    const minted = await mintLink(study.id);
    expect(minted.status).toBe(200);
    const { token: code, url } = await minted.json() as { token: string; url: string };
    expect(url).toBe(`${ORIGIN}/p/${code}`);
    // Only the code's digest is stored.
    expect(await sql('SELECT id FROM participant_links')).toEqual([{ id: await sha256Hex(code) }]);

    const { response: exchanged, session } = await exchange(code);
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get('cache-control')).toBe('no-store');
    expect(session).not.toBeNull();

    const consent = await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)));
    expect(consent.status).toBe(200);
    await expect(consent.json()).resolves.toEqual({ success: true, preview: false, acceptedAt: T0 });

    const greeting = await greetingPOST(participantRequest('/api/greeting', session!, {}));
    expect(greeting.status).toBe(200);
    await expect(greeting.json()).resolves.toEqual({ greeting: 'A synthetic greeting.' });
    const turn = await interviewPOST(participantRequest('/api/interview', session!, interviewBody));
    expect(turn.status).toBe(200);
    expect(providerFactory).toHaveBeenCalledTimes(2);
    for (const [config] of providerFactory.mock.calls) {
      expect(config).toMatchObject({ id: study.id, aiProvider: 'openai', aiModel: STUDY_MODEL });
    }

    const saved = await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)));
    expect(saved.status).toBe(200);
    const interviewId = `session-${session!.handle}`;
    await expect(saved.json()).resolves.toEqual({ success: true, id: interviewId, created: true });

    expect(await sql('SELECT id, study_id, link_id FROM interviews')).toEqual([
      { id: interviewId, study_id: study.id, link_id: await sha256Hex(code) },
    ]);
    const jobs = await sql<{ generation: number; state: string; requested_provider: string; requested_model: string; input_json: string }>(
      'SELECT generation, state, requested_provider, requested_model, input_json FROM analysis_jobs WHERE interview_id = ?',
      interviewId,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ generation: 1, state: 'pending', requested_provider: 'openai', requested_model: STUDY_MODEL });
    expect(JSON.parse(jobs[0].input_json)).toMatchObject({ studyRevision: study.revision, requestedModel: STUDY_MODEL });
    expect(await sql('SELECT interview_count, is_locked FROM studies WHERE id = ?', study.id)).toEqual([
      { interview_count: 1, is_locked: 1 },
    ]);
    expect(await alarmAt()).not.toBeNull();
    // the Queue consumer runs the job; the route never does.
    expect(afterMock).not.toHaveBeenCalled();
    expect(providerFactory).toHaveBeenCalledTimes(2);

    const replay = await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)));
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual({ success: true, id: interviewId, created: false, duplicate: true });
    expect(await sql('SELECT COUNT(*) AS n FROM analysis_jobs')).toEqual([{ n: 1 }]);
  });

  it('draining refuses new collection and link creation but lets a started session continue; frozen refuses the session', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const { session } = await exchange(code);
    expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)))).status).toBe(200);

    await setMaintenance('draining');
    const { response: refusedEntry } = await exchange(code);
    expect(refusedEntry.status).toBe(503);
    expect(refusedEntry.headers.get('set-cookie')).toBeNull();
    await expect(refusedEntry.json()).resolves.toEqual({
      valid: false,
      error: 'New interviews cannot start right now. Please try again later.',
      retryable: true,
      reason: 'maintenance',
    });
    const refusedMint = await mintLink(study.id);
    expect(refusedMint.status).toBe(503);
    await expect(refusedMint.json()).resolves.toMatchObject({ retryable: true, reason: 'maintenance' });
    expect((await greetingPOST(participantRequest('/api/greeting', session!, {}))).status).toBe(200);

    await setMaintenance('frozen');
    // The object refuses the session's own link check; each route answers
    // with its held-workspace copy and the public reason.
    const frozen = await heldParticipantResponses(session!, study.id);
    expect(frozen).toEqual({
      consent: {
        status: 503,
        body: { error: 'Consent cannot be recorded right now. Please try again later.', retryable: true, reason: 'maintenance' },
      },
      greeting: {
        status: 503,
        body: { error: 'This interview is paused for maintenance. Please try again later.', retryable: true, reason: 'maintenance' },
      },
      interview: {
        status: 503,
        body: { error: 'This interview is paused for maintenance. Please try again later.', retryable: true, reason: 'maintenance' },
      },
      save: {
        status: 503,
        body: {
          error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
          retryable: true,
          reason: 'maintenance',
        },
      },
    });
    expect(providerFactory).toHaveBeenCalledTimes(1);
    expect(await sql('SELECT COUNT(*) AS n FROM interviews')).toEqual([{ n: 0 }]);
  });

  it('an epoch hold refuses consent, greeting, interview and save as workspace-unavailable; only the save stays retryable', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const { session } = await exchange(code);
    expect(session).not.toBeNull();

    // A restored object whose activated epoch no longer matches the deployment.
    await sql('UPDATE workspace_meta SET activated_epoch = ?', 'ep_ffffffffffffffffffffffffffffffff');
    const held = await heldParticipantResponses(session!, study.id);

    expect(held).toEqual({
      consent: {
        status: 503,
        body: {
          error: 'Consent cannot be recorded because this study is unavailable. Please contact the researcher.',
          retryable: false,
          reason: 'workspace-unavailable',
        },
      },
      greeting: {
        status: 503,
        body: {
          error: 'This interview is unavailable right now. Please contact the researcher.',
          retryable: false,
          reason: 'workspace-unavailable',
        },
      },
      interview: {
        status: 503,
        body: {
          error: 'This interview is unavailable right now. Please contact the researcher.',
          retryable: false,
          reason: 'workspace-unavailable',
        },
      },
      // The browser keeps the transcript and retries the save.
      save: {
        status: 503,
        body: {
          error: 'Storage is temporarily unavailable. Interview not saved. Please try again.',
          retryable: true,
          reason: 'workspace-unavailable',
        },
      },
    });
    expect(JSON.stringify(held)).not.toContain('epoch');
    expect(providerFactory).not.toHaveBeenCalled();
    expect(await sql('SELECT COUNT(*) AS n FROM interviews')).toEqual([{ n: 0 }]);
    expect(await sql('SELECT COUNT(*) AS n FROM consents')).toEqual([{ n: 0 }]);
  });

  it('a revoked link refuses the session, including a replay of its committed save', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const { session } = await exchange(code);
    await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)));
    expect((await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)))).status).toBe(200);

    const revoked = await linksDELETE(
      await researcherRequest(`${ORIGIN}/api/studies/${study.id}/participant-links`, 'DELETE', { linkId: await sha256Hex(code) }),
      { params: Promise.resolve({ id: study.id }) },
    );
    expect(revoked.status).toBe(200);

    const replay = await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)));
    expect(replay.status).toBe(403);
    await expect(replay.json()).resolves.toEqual({ error: 'Participant link is no longer active.' });
    expect((await exchange(code)).response.status).toBe(403);
    expect(await sql('SELECT COUNT(*) AS n FROM analysis_jobs')).toEqual([{ n: 1 }]);
  });
});

async function editStudy(studyId: string, body: Record<string, unknown>): Promise<Response> {
  return studyPUT(
    await researcherRequest(`${ORIGIN}/api/studies/${studyId}`, 'PUT', body),
    { params: Promise.resolve({ id: studyId }) },
  );
}

async function consentedSession(code: string, studyId: string): Promise<Session> {
  const { session } = await exchange(code);
  expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(studyId)))).status).toBe(200);
  return session!;
}

describe('a link follows its study', () => {
  it('a study with a completed interview is edited in one request; the same link then opens revision 2 and saves under it', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const first = await consentedSession(code, study.id);
    expect((await savePOST(participantRequest('/api/interviews/save', first, saveBody(study.id)))).status).toBe(200);

    const edited = await editStudy(study.id, { config: { consentText: 'The revised consent text.' }, expectedRevision: 1 });
    expect(edited.status).toBe(200);
    await expect(edited.json()).resolves.toMatchObject({ study: { revision: 2, config: { consentText: 'The revised consent text.' } } });

    const { response, session } = await exchange(code);
    expect(response.status).toBe(200);
    await expect(response.clone().json()).resolves.toMatchObject({ data: { studyConfig: { consentText: 'The revised consent text.' } } });
    expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)))).status).toBe(200);
    expect((await greetingPOST(participantRequest('/api/greeting', session!, {}))).status).toBe(200);
    expect((await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)))).status).toBe(200);
    const [record] = await sql<{ study_revision: number; record_json: string }>(
      'SELECT study_revision, record_json FROM interviews WHERE id = ?', `session-${session!.handle}`,
    );
    expect(record.study_revision).toBe(2);
    expect(JSON.parse(record.record_json)).toMatchObject({ studyRevision: 2 });
  });

  it('consent and thank-you text with square brackets is saved and shown to the participant as written', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const consentText = 'Protocol [IRB 2026-12]. Contact [the research team](mailto:team@example.org).';
    const thankYouText = 'Thank you, [Participant].';
    const edited = await editStudy(study.id, { config: { consentText, thankYouText }, expectedRevision: 1 });
    expect(edited.status).toBe(200);

    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const { response, session } = await exchange(code);
    expect(response.status).toBe(200);
    await expect(response.clone().json()).resolves.toMatchObject({ data: { studyConfig: { consentText, thankYouText } } });
    expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)))).status).toBe(200);
  });

  it('a session consented at revision 1 is refused on its next turn and at save after an edit, with its own code', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const session = await consentedSession(code, study.id);

    expect((await editStudy(study.id, { config: { consentText: 'The revised consent text.' } })).status).toBe(200);

    for (const response of [
      await interviewPOST(participantRequest('/api/interview', session, interviewBody)),
      await savePOST(participantRequest('/api/interviews/save', session, saveBody(study.id))),
    ]) {
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ code: 'STUDY_CHANGED' });
    }
    expect(providerFactory).not.toHaveBeenCalled();
    expect(await sql('SELECT COUNT(*) AS n FROM interviews')).toEqual([{ n: 0 }]);
  });

  it('a link that expires after admission: the next turn and the save succeed; a new exchange is refused', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL, linkExpiration: '7days' });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    vi.setSystemTime(T0 + 7 * DAY - 10 * 60_000);
    const session = await consentedSession(code, study.id);

    vi.setSystemTime(T0 + 7 * DAY + 5 * 60_000);
    expect((await interviewPOST(participantRequest('/api/interview', session, interviewBody))).status).toBe(200);
    expect((await savePOST(participantRequest('/api/interviews/save', session, saveBody(study.id)))).status).toBe(200);
    const { response } = await exchange(code);
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('pausing participant access stops an admitted session', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const session = await consentedSession(code, study.id);

    expect((await editStudy(study.id, { linksEnabled: false })).status).toBe(200);
    expect((await interviewPOST(participantRequest('/api/interview', session, interviewBody))).status).toBe(403);
    expect((await savePOST(participantRequest('/api/interviews/save', session, saveBody(study.id)))).status).toBe(403);
    expect(await sql('SELECT COUNT(*) AS n FROM interviews')).toEqual([{ n: 0 }]);
  });
});

// Consent does not depend on the provider route. Only the Worker env changes
// between the two routes; the object and the routes are real.
const GATEWAY_ENV = {
  AI_TRANSPORT: 'cloudflare-gateway',
  CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CF_AI_GATEWAY_ID: 'oi-workers-test',
  CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
};

function useWorkerEnv(extra: Record<string, string>): void {
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
  const invocation: WorkerInvocation = {
    env: { ...testEnv, ADMIN_PASSWORD, ...extra },
    identity: { kind: 'address', address: '203.0.113.7' },
  };
  runtime[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

describe('a transport switch during an interview', () => {
  it('a session consented on direct keeps its turns, consent replay and save after the move to the gateway, recording no route', async () => {
    const study = await createStudy({ aiProvider: 'openai', aiModel: STUDY_MODEL });
    const { token: code } = await (await mintLink(study.id)).json() as { token: string };
    const { session } = await exchange(code);
    expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)))).status).toBe(200);

    useWorkerEnv(GATEWAY_ENV);
    expect((await greetingPOST(participantRequest('/api/greeting', session!, {}))).status).toBe(200);
    expect((await interviewPOST(participantRequest('/api/interview', session!, interviewBody))).status).toBe(200);
    expect(providerFactory.mock.calls[1][1]).toMatchObject({
      route: { transport: 'cloudflare-gateway', accountId: GATEWAY_ENV.CF_AI_GATEWAY_ACCOUNT_ID, gatewayId: GATEWAY_ENV.CF_AI_GATEWAY_ID },
    });
    expect((await consentPOST(participantRequest('/api/consent', session!, consentBody(study.id)))).status).toBe(200);
    expect(await sql('SELECT COUNT(*) AS n FROM consents')).toEqual([{ n: 1 }]);

    expect((await savePOST(participantRequest('/api/interviews/save', session!, saveBody(study.id)))).status).toBe(200);
    const [consentRow] = await sql<{ record_json: string }>('SELECT record_json FROM consents');
    expect(JSON.parse(consentRow.record_json)).not.toHaveProperty('disclosedTransport');
    const [record] = await sql<{ record_json: string }>('SELECT record_json FROM interviews');
    expect(JSON.parse(record.record_json)).not.toHaveProperty('consentTransport');
    expect(JSON.parse(record.record_json)).not.toHaveProperty('providerCommitment');
    const [job] = await sql<{ input_json: string }>('SELECT input_json FROM analysis_jobs');
    expect(JSON.parse(job.input_json)).not.toHaveProperty('disclosedTransport');
  });
});
