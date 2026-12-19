// @vitest-environment node
//
// The participant's routes under /p/api: one case per closed reply of the
// method each route calls. Real configuration, readiness gate, tokens,
// cookies, limits and Durable Object client; only the WorkspaceStore object is
// scripted. A session's cookie is always obtained the way a browser obtains
// it: by entering a link and accepting the offered page.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analysisQueue,
  clearInvocation,
  CLOUDFLARE_ENV,
  installInvocation,
  ORIGIN,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
} from '../fixtures/workerRuntime';
import { makeProtocol } from '../fixtures/protocol';

import { POST as enterPOST } from '@/app/p/api/enter/route';
import { POST as consentPOST } from '@/app/p/api/consent/route';
import { POST as turnPOST } from '@/app/p/api/turn/route';
import { POST as finishPOST } from '@/app/p/api/finish/route';
import { POST as leavePOST } from '@/app/p/api/leave/route';
import { GET as stateGET } from '@/app/p/api/state/route';
import { POST as transcribePOST } from '@/app/p/api/transcribe/route';
import * as jose from 'jose';
import {
  getParticipantSessionCookieName,
  getParticipantSigningSecret,
  PARTICIPANT_AUDIENCE,
  PARTICIPANT_TOKEN_TYPE,
  TOKEN_ISSUER,
} from '@/lib/auth';
import type { Session, Turn } from '@/lib/conversation/types';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import { hmacSha256Hex } from '@/lib/digest';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { getParticipantRateLimitCounters } from '@/lib/rateLimit';
import type { BeginTurnReply, EnterLinkReply, SessionPage, SessionStateReply, StartSessionReply } from '@/lib/storage/methods';
import { WORKERS_AI_TRANSCRIPTION_MODEL } from '@/lib/transcription/workersAi';
import { encodeWav } from '@/lib/voice/wavClip';
import { participantApi } from '@/services/participantApi';

const STUDY_ID = 'study-p';
const LINK_CODE = `${'P'.repeat(21)}_${'z'.repeat(21)}`;
const LINK_ID = sha256(LINK_CODE);
const REVISION = 4;
const T0 = 1_790_000_000_000;
const ENDS_BY = Date.now() + 7 * 24 * 60 * 60 * 1000;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function v5ParticipantToken(handle: string): Promise<string> {
  return new jose.SignJWT({
    type: PARTICIPANT_TOKEN_TYPE,
    version: 1,
    studyId: STUDY_ID,
    studyRevision: REVISION,
    linkId: LINK_ID,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(TOKEN_ISSUER)
    .setAudience(PARTICIPANT_AUDIENCE)
    .setJti(handle)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(getParticipantSigningSecret());
}

const protocol = makeProtocol();
const offered: Extract<EnterLinkReply, { status: 'offered' }> = {
  status: 'offered',
  linkId: LINK_ID,
  studyId: STUDY_ID,
  revision: REVISION,
  ground: 'teal',
  languages: protocol.languages,
  page: protocol.languages.map((language) => renderConsentPage(protocol, language)),
};

function sessionFor(input: { sessionDigest: string; language: Session['language'] }): Session {
  return {
    idDigest: input.sessionDigest, studyId: STUDY_ID, linkId: LINK_ID, revision: REVISION, language: input.language,
    acceptedAt: T0, lastTurnAt: T0, endsBy: ENDS_BY,
  };
}

const ANSWER: Turn = { seq: 2, at: T0 + 2, role: 'participant', text: 'We drop the weekly report first.', messageId: 'message-0001' };
const REPLY: Turn = {
  seq: 3, at: T0 + 3, role: 'interviewer', text: 'Who decides that?', covered: ['set-aside'], revisit: [2],
  profile: [{ fieldId: 'role', value: 'Team lead', status: 'extracted' }], concludes: false,
  execution: { release: '6.0.0+test', model: 'gemini-4-carbon-001', routedProvider: null },
};

const PAGE: SessionPage = { name: protocol.name, ground: 'teal', language: 'fr', voice: 'installation', thankYou: 'Merci.', researcherContact: 'ana@uni.example' };

/** The budget the object receives for `operation` on the session `handle`: the participant limits, their keys salted. */
async function budgetOf(operation: 'greeting' | 'interview' | 'save' | 'transcribe', handle: string) {
  const counters = getParticipantRateLimitCounters(STUDY_ID, operation, { sessionId: handle, linkId: LINK_ID })!;
  return {
    counters: await Promise.all(counters.map(async (counter) => ({ ...counter, key: await hmacSha256Hex(CLOUDFLARE_ENV.RATE_LIMIT_SALT, counter.key) }))),
  };
}

const workspace = scriptedWorkspace();
const aiRun = vi.fn();

beforeEach(() => {
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue, AI: { run: aiRun } },
    { kind: 'address', address: '203.0.113.21' },
  );
  workspace.reset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearInvocation();
});

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function enter(cookie = ''): Promise<Response> {
  return enterPOST(post('/p/api/enter', { code: LINK_CODE }, cookie ? { Cookie: cookie } : {}));
}

/** Enters the link and accepts the page in French, as a browser does; the store answers `started`. */
async function startedSession() {
  scriptMethod(workspace, 'enterLink', () => offered);
  scriptMethod(workspace, 'startSession', (input) => ({ status: 'started', session: sessionFor(input) }));
  const { offer } = await (await enter()).json();
  const response = await consentPOST(post('/p/api/consent', { offer, language: 'fr' }));
  const { handle } = await response.json();
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  workspace.calls.length = 0;
  return { handle: handle as string, cookie, headers: { Cookie: cookie, [PARTICIPANT_SESSION_HEADER]: handle as string } };
}

describe('POST /p/api/enter', () => {
  it('offers the consent page in each language with a signed offer, and shows the store no session for a new browser', async () => {
    scriptMethod(workspace, 'enterLink', () => offered);

    const response = await enter();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body).toEqual({ status: 'offered', offer: expect.any(String), ground: 'teal', languages: ['en', 'fr'], page: offered.page });
    expect(workspace.inputs('enterLink')).toEqual([{ linkId: LINK_ID, now: expect.any(Number), presentedSessions: [] }]);
  });

  it('names the open session this browser holds a cookie for by its handle, and says when the link takes nothing new', async () => {
    const { handle, cookie } = await startedSession();
    scriptMethod(workspace, 'enterLink', (input) => ({
      ...offered,
      resumable: { sessionDigest: input.presentedSessions[0], startedAt: T0 },
      closed: 'paused',
    }));

    const body = await (await enter(cookie)).json();

    expect(workspace.inputs('enterLink')[0].presentedSessions).toEqual([sha256(handle)]);
    expect(body.resumable).toEqual({ handle, startedAt: T0 });
    expect(body.closed).toBe('paused');
  });

  it('does not present a 5.x session cookie', async () => {
    scriptMethod(workspace, 'enterLink', () => offered);
    const handle = '3f0c9a52-7c1e-4b8e-9a51-1d2e3f4a5b6c';
    const token = await v5ParticipantToken(handle);

    await enter(`${getParticipantSessionCookieName(handle)}=${token}`);

    expect(workspace.inputs('enterLink')[0].presentedSessions).toEqual([]);
  });

  it.each([
    ['not-found', 404],
    ['expired', 410],
    ['revoked', 410],
    ['paused', 409],
  ] as const)('answers a link that is %s with that status and no offer', async (status, http) => {
    scriptMethod(workspace, 'enterLink', () => ({ status }));

    const response = await enter();

    expect(response.status).toBe(http);
    expect(await response.json()).toEqual({ status });
  });

  it('answers a held store and an unreachable one as not available, to try again', async () => {
    scriptMethod(workspace, 'enterLink', () => ({ status: 'held', reason: 'maintenance' }));
    const held = await enter();
    expect(held.status).toBe(503);
    expect(await held.json()).toMatchObject({ status: 'held', retryable: true });

    workspace.reset();
    const unreachable = await enter();
    expect(unreachable.status).toBe(503);
    expect(await unreachable.json()).toMatchObject({ status: 'unavailable', retryable: true });
  });
});

describe('POST /p/api/consent', () => {
  async function offer(): Promise<string> {
    scriptMethod(workspace, 'enterLink', () => offered);
    return (await (await enter()).json()).offer;
  }

  it('starts the session under the offered version and sets its cookie until the session must have ended', async () => {
    scriptMethod(workspace, 'startSession', (input) => ({ status: 'started', session: sessionFor(input) }));

    const response = await consentPOST(post('/p/api/consent', { offer: await offer(), language: 'fr' }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ status: 'started', handle: expect.stringMatching(/^[a-f0-9-]{36}$/), endsBy: ENDS_BY });
    const [started] = workspace.inputs('startSession');
    expect(started).toMatchObject({
      sessionDigest: sha256(body.handle), linkId: LINK_ID, studyId: STUDY_ID, revision: REVISION, language: 'fr',
    });
    expect(started.budget).toEqual(await budgetOf('save', body.handle));
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain(`${getParticipantSessionCookieName(body.handle)}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=strict/i);
    expect(cookie).toMatch(/Path=\/p(;|$)/);
    expect(cookie).toContain(`Expires=${new Date(ENDS_BY).toUTCString()}`);
  });

  it('gives a second accept of the same offer the same session', async () => {
    const digests: string[] = [];
    scriptMethod(workspace, 'startSession', (input) => {
      digests.push(input.sessionDigest);
      return { status: digests.length === 1 ? 'started' : 'already-started', session: sessionFor(input) };
    });
    const accepted = await offer();

    const first = await (await consentPOST(post('/p/api/consent', { offer: accepted, language: 'en' }))).json();
    const second = await consentPOST(post('/p/api/consent', { offer: accepted, language: 'en' }));

    expect(await second.json()).toEqual(first);
    expect(second.headers.get('set-cookie')).toContain(getParticipantSessionCookieName(first.handle));
    expect(digests[1]).toBe(digests[0]);
  });

  it.each([
    [{ status: 'paused' }, 409],
    [{ status: 'link-inactive' }, 410],
    [{ status: 'limited', retryAfterSeconds: 120 }, 429],
  ] as Array<[StartSessionReply, number]>)('refuses with $status and sets no cookie', async (reply, http) => {
    scriptMethod(workspace, 'startSession', () => reply);

    const response = await consentPOST(post('/p/api/consent', { offer: await offer(), language: 'en' }));

    expect(response.status).toBe(http);
    expect(await response.json()).toEqual(reply);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('retry-after')).toBe(reply.status === 'limited' ? '120' : null);
  });

  it('asks the page to enter the link again for an offer it did not sign, without asking the store', async () => {
    const response = await consentPOST(post('/p/api/consent', { offer: `${await offer()}x`, language: 'en' }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: 'offer-expired' });
    expect(workspace.methods()).toEqual(['enterLink']);
  });

  it('refuses a language the offered page was not shown in', async () => {
    const response = await consentPOST(post('/p/api/consent', { offer: await offer(), language: 'ja' }));

    expect(response.status).toBe(400);
    expect(workspace.methods()).toEqual(['enterLink']);
  });

  it('answers a start whose reply was lost as ambiguous, so the page accepts the same offer again', async () => {
    const response = await consentPOST(post('/p/api/consent', { offer: await offer(), language: 'en' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: 'ambiguous', retryable: true });
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});

describe('POST /p/api/turn', () => {
  it('asks for the opening against the greeting limits and shows the page the words only', async () => {
    const { handle, headers } = await startedSession();
    const opening: Turn = { ...REPLY, seq: 1, text: 'Bonjour. Parlez-moi de votre équipe.' };
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [opening] }));

    const response = await turnPOST(post('/p/api/turn', { kind: 'opening' }, headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'recorded',
      turns: [{ seq: 1, at: opening.at, role: 'interviewer', text: 'Bonjour. Parlez-moi de votre équipe.' }],
    });
    const [input] = workspace.inputs('beginTurn');
    expect(input).toMatchObject({ sessionDigest: sha256(handle), request: { kind: 'opening' } });
    expect(input.budget).toEqual(await budgetOf('greeting', handle));
  });

  it('delivers an answer with its message id against the interview limits; a closing reply needs no further step', async () => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [ANSWER, REPLY], ended: { how: 'concluded' } }));
    const request = { kind: 'answer', messageId: ANSWER.messageId, text: ANSWER.text };

    const response = await turnPOST(post('/p/api/turn', request, headers));

    expect(await response.json()).toEqual({
      status: 'recorded',
      turns: [
        { seq: 2, at: ANSWER.at, role: 'participant', text: ANSWER.text, messageId: ANSWER.messageId },
        { seq: 3, at: REPLY.at, role: 'interviewer', text: REPLY.text },
      ],
      ended: { how: 'concluded' },
    });
    const [input] = workspace.inputs('beginTurn');
    expect(input.request).toEqual(request);
    expect(input.budget).toEqual(await budgetOf('interview', handle));
  });

  it('asks again under a request id: for the opening against the greeting limits, after an answer against the interview limits', async () => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [REPLY] }));
    const opening = { kind: 'ask-again', forSeq: 0, requestId: 'request-0001' };
    const reply = { kind: 'ask-again', forSeq: 2, requestId: 'request-0002' };

    await turnPOST(post('/p/api/turn', opening, headers));
    await turnPOST(post('/p/api/turn', reply, headers));

    const [first, second] = workspace.inputs('beginTurn');
    expect(first.request).toEqual(opening);
    expect(first.budget).toEqual(await budgetOf('greeting', handle));
    expect(second.request).toEqual(reply);
    expect(second.budget).toEqual(await budgetOf('interview', handle));
  });

  it.each([
    [{ status: 'replay', turns: [] }, 200],
    [{ status: 'failed', forSeq: 2 }, 502],
    [{ status: 'uncertain', forSeq: 2 }, 504],
    [{ status: 'pending', since: T0 }, 202],
    [{ status: 'input-full' }, 200],
    [{ status: 'conflict' }, 409],
    [{ status: 'too-long' }, 413],
    [{ status: 'ended', how: 'ended-by-researcher', kept: false }, 410],
    [{ status: 'not-found' }, 404],
    [{ status: 'limited', retryAfterSeconds: 30 }, 429],
  ] as Array<[BeginTurnReply, number]>)('answers $status as the store said it', async (reply, http) => {
    const { headers } = await startedSession();
    scriptMethod(workspace, 'beginTurn', () => reply);

    const response = await turnPOST(post('/p/api/turn', { kind: 'answer', messageId: ANSWER.messageId, text: ANSWER.text }, headers));

    expect(response.status).toBe(http);
    expect(await response.json()).toEqual(reply);
    expect(response.headers.get('retry-after')).toBe(reply.status === 'limited' ? '30' : null);
  });

  it('answers a delivery whose reply was lost as ambiguous: the page reads the state', async () => {
    const { headers } = await startedSession();

    const response = await turnPOST(post('/p/api/turn', { kind: 'opening' }, headers));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: 'ambiguous' });
  });

  it.each([
    ['no cookie', (session: { handle: string }) => ({ [PARTICIPANT_SESSION_HEADER]: session.handle })],
    ['no handle', (session: { cookie: string }) => ({ Cookie: session.cookie })],
    // The cookie is renamed with the handle: only the handle signed into the token tells them apart.
    ['another session\'s handle', (session: { cookie: string }) => {
      const other = '11111111-2222-4333-8444-555555555555';
      const token = session.cookie.slice(session.cookie.indexOf('=') + 1);
      return { Cookie: `${getParticipantSessionCookieName(other)}=${token}`, [PARTICIPANT_SESSION_HEADER]: other };
    }],
  ])('refuses a request with %s before the store is asked', async (_name, headersOf) => {
    const session = await startedSession();

    const response = await turnPOST(post('/p/api/turn', { kind: 'opening' }, headersOf(session)));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ status: 'no-session' });
    expect(workspace.calls).toEqual([]);
  });

  it('refuses a 5.x session cookie', async () => {
    const handle = '3f0c9a52-7c1e-4b8e-9a51-1d2e3f4a5b6c';
    const token = await v5ParticipantToken(handle);

    const response = await turnPOST(post('/p/api/turn', { kind: 'opening' }, {
      Cookie: `${getParticipantSessionCookieName(handle)}=${token}`,
      [PARTICIPANT_SESSION_HEADER]: handle,
    }));

    expect(response.status).toBe(401);
  });

  it.each([
    [{ kind: 'answer', messageId: ANSWER.messageId, text: '   ' }],
    [{ kind: 'answer', text: 'An answer with no id' }],
    [{ kind: 'ask-again', forSeq: -1, requestId: 'request-0001' }],
    [{ kind: 'greeting' }],
  ])('refuses a request that is not a turn before the store is asked: %j', async (body) => {
    const { headers } = await startedSession();

    const response = await turnPOST(post('/p/api/turn', body, headers));

    expect(response.status).toBe(400);
    expect(workspace.calls).toEqual([]);
  });
});

describe('GET /p/api/state', () => {
  async function state(reply: SessionStateReply) {
    const { headers } = await startedSession();
    scriptMethod(workspace, 'sessionState', () => reply);
    return stateGET(new Request(`${ORIGIN}/p/api/state`, { headers }));
  }

  it('shows an open session what its page reads, its turns and a running call', async () => {
    const response = await state({ status: 'open', page: PAGE, turns: [ANSWER, REPLY], pending: { since: T0 + 9 }, endsBy: ENDS_BY });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'open',
      page: PAGE,
      turns: [
        { seq: 2, at: ANSWER.at, role: 'participant', text: ANSWER.text, messageId: ANSWER.messageId },
        { seq: 3, at: REPLY.at, role: 'interviewer', text: REPLY.text },
      ],
      pending: { since: T0 + 9 },
      endsBy: ENDS_BY,
    });
  });

  it('gives a kept interview its eight-character reference and never its id', async () => {
    const response = await state({ status: 'ended', page: PAGE, how: 'finished', interviewId: 'session-3f9a2c1b77d04e2fa1b2c3d4e5f60718' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ended', page: PAGE, how: 'finished', reference: '3f9a2c1b' });
  });

  it('gives an interview that was not kept no reference', async () => {
    const response = await state({ status: 'ended', page: PAGE, how: 'lapsed', interviewId: null });

    expect(await response.json()).toEqual({ status: 'ended', page: PAGE, how: 'lapsed', reference: null });
  });

  it('answers a session the store does not have as not found', async () => {
    const response = await state({ status: 'not-found' });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ status: 'not-found' });
  });
});

describe('POST /p/api/finish and /p/api/leave', () => {
  it.each([
    [{ status: 'finished' }, 200],
    [{ status: 'already-ended', how: 'lapsed', kept: false }, 200],
    [{ status: 'not-found' }, 404],
  ] as const)('finish answers $status', async (reply, http) => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'finishSession', () => reply);

    const response = await finishPOST(post('/p/api/finish', {}, headers));

    expect(response.status).toBe(http);
    expect(await response.json()).toEqual(reply);
    expect(workspace.inputs('finishSession')).toEqual([{ sessionDigest: sha256(handle), now: expect.any(Number) }]);
  });

  it.each([
    [{ status: 'deleted' }, 200],
    [{ status: 'already-ended', how: 'finished', kept: true }, 200],
    [{ status: 'not-found' }, 404],
  ] as const)('leave answers $status', async (reply, http) => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'leaveSession', () => reply);

    const response = await leavePOST(post('/p/api/leave', {}, headers));

    expect(response.status).toBe(http);
    expect(await response.json()).toEqual(reply);
    expect(workspace.inputs('leaveSession')).toEqual([{ sessionDigest: sha256(handle), now: expect.any(Number) }]);
  });

  it('neither acts without the session\'s cookie', async () => {
    expect((await finishPOST(post('/p/api/finish', {}))).status).toBe(401);
    expect((await leavePOST(post('/p/api/leave', {}))).status).toBe(401);
    expect(workspace.calls).toEqual([]);
  });
});

describe('POST /p/api/transcribe', () => {
  const clip = encodeWav(new Float32Array(16_000).map((_, index) => Math.sin(index / 10) * 0.2));

  function clipRequest(headers: Record<string, string>, contentType = 'audio/wav'): Request {
    return new Request(`${ORIGIN}/p/api/transcribe`, { method: 'POST', headers: { ...headers, 'Content-Type': contentType }, body: clip as BodyInit });
  }

  it('turns an admitted clip into text once, in the language the store names', async () => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'admitTranscription', () => ({ status: 'admitted', language: 'fr' }));
    aiRun.mockResolvedValue({ text: ' une réponse dictée ' });

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'une réponse dictée' });
    expect(workspace.inputs('admitTranscription')).toEqual([
      { sessionDigest: sha256(handle), budget: await budgetOf('transcribe', handle), now: expect.any(Number), v8: true },
    ]);
    expect(aiRun).toHaveBeenCalledTimes(1);
    expect(aiRun).toHaveBeenCalledWith(WORKERS_AI_TRANSCRIPTION_MODEL, expect.objectContaining({ language: 'fr' }));
  });

  it.each([
    [{ status: 'not-offered' }, 403],
    [{ status: 'limited', retryAfterSeconds: 600 }, 429],
    [{ status: 'ended' }, 410],
    [{ status: 'not-found' }, 404],
  ] as const)('does not call the speech model when the store answers $status', async (reply, http) => {
    const { headers } = await startedSession();
    scriptMethod(workspace, 'admitTranscription', () => reply);

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(http);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('refuses anything but a voice clip before the store is asked, and a clip with no session before it is read', async () => {
    const { headers } = await startedSession();
    const anonymous = clipRequest({});

    expect((await transcribePOST(clipRequest(headers, 'audio/webm'))).status).toBe(415);
    expect((await transcribePOST(anonymous)).status).toBe(401);
    expect(anonymous.bodyUsed).toBe(false);
    expect(workspace.calls).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
  });
});

describe('every /p/api route', () => {
  it('is closed while the installation is not ready', async () => {
    vi.stubEnv('PARTICIPANT_TOKEN_SECRET', '');

    const response = await enter();

    expect(response.status).toBe(503);
    expect(workspace.calls).toEqual([]);
  });

  it('answers an input the store refuses as malformed, on every route: the page reads the state', async () => {
    const { headers } = await startedSession();
    const { offer } = await (await enter()).json();
    const methods = ['enterLink', 'startSession', 'beginTurn', 'sessionState', 'finishSession', 'leaveSession', 'admitTranscription'] as const;
    for (const method of methods) scriptMethod(workspace, method, () => ({ status: 'invalid' }));
    const clip = encodeWav(new Float32Array(16_000).map((_, index) => Math.sin(index / 10) * 0.2));

    const responses = [
      await enter(),
      await consentPOST(post('/p/api/consent', { offer, language: 'fr' })),
      await turnPOST(post('/p/api/turn', { kind: 'ask-again', forSeq: 9, requestId: 'request-0001' }, headers)),
      await stateGET(new Request(`${ORIGIN}/p/api/state`, { headers })),
      await finishPOST(post('/p/api/finish', {}, headers)),
      await leavePOST(post('/p/api/leave', {}, headers)),
      await transcribePOST(new Request(`${ORIGIN}/p/api/transcribe`, { method: 'POST', headers: { ...headers, 'Content-Type': 'audio/wav' }, body: clip as BodyInit })),
    ];

    for (const response of responses) {
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ status: 'malformed' });
    }
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('refuses a Workers subrequest', async () => {
    installInvocation({ ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue }, { kind: 'subrequest' });

    const response = await enter();

    expect(response.status).toBe(403);
    expect(workspace.calls).toEqual([]);
  });
});

describe('the browser client against the routes', () => {
  const ROUTES: Record<string, (request: Request) => Promise<Response>> = {
    '/p/api/enter': enterPOST,
    '/p/api/consent': consentPOST,
    '/p/api/turn': turnPOST,
    '/p/api/state': stateGET,
    '/p/api/finish': finishPOST,
    '/p/api/leave': leavePOST,
  };

  /** `fetch` as a browser on this origin does it: the request reaches the route, and the cookies it set come back on the next one. */
  function browser() {
    const jar = new Map<string, string>();
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (jar.size > 0) headers.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
      const response = await ROUTES[path](new Request(`${ORIGIN}${path}`, { method: init.method, headers, body: init.body }));
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
      }
      return response;
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('walks a link to a finished interview, and finds the session again from the link', async () => {
    browser();
    scriptMethod(workspace, 'enterLink', (input) => (input.presentedSessions.length === 0
      ? offered
      : { ...offered, resumable: { sessionDigest: input.presentedSessions[0], startedAt: T0 } }));
    scriptMethod(workspace, 'startSession', (input) => ({ status: 'started', session: sessionFor(input) }));
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [ANSWER, REPLY] }));
    scriptMethod(workspace, 'sessionState', () => ({ status: 'open', page: PAGE, turns: [ANSWER, REPLY], endsBy: ENDS_BY }));
    scriptMethod(workspace, 'finishSession', () => ({ status: 'finished' }));

    const entered = await participantApi.enter(LINK_CODE);
    if (entered.status !== 'offered') throw new Error(`entered: ${entered.status}`);
    const started = await participantApi.consent(entered.offer, 'fr');
    if (started.status !== 'started') throw new Error(`started: ${started.status}`);
    const { handle } = started;

    expect(await participantApi.turn(handle, { kind: 'answer', messageId: ANSWER.messageId, text: ANSWER.text })).toEqual({
      status: 'recorded',
      turns: [
        { seq: 2, at: T0 + 2, role: 'participant', text: ANSWER.text, messageId: ANSWER.messageId },
        { seq: 3, at: T0 + 3, role: 'interviewer', text: REPLY.text },
      ],
    });
    expect(await participantApi.state(handle)).toMatchObject({ status: 'open', page: PAGE });
    expect(await participantApi.enter(LINK_CODE)).toMatchObject({ status: 'offered', resumable: { handle, startedAt: T0 } });
    expect(await participantApi.finish(handle)).toEqual({ status: 'finished' });
    expect(workspace.inputs('finishSession')).toEqual([{ sessionDigest: sha256(handle), now: expect.any(Number) }]);
  });

  it('is told nothing it can act on by a held store, an unreachable one, a refused input or another tab\'s handle', async () => {
    browser();
    const { handle } = await startedSession();

    // The session's cookie was set on a response this browser never received.
    expect(await participantApi.state(handle)).toEqual({ status: 'no-session' });

    scriptMethod(workspace, 'enterLink', () => ({ status: 'held', reason: 'maintenance' }));
    expect(await participantApi.enter(LINK_CODE)).toEqual({ status: 'unreachable' });
    scriptMethod(workspace, 'enterLink', () => ({ status: 'invalid' }));
    expect(await participantApi.enter(LINK_CODE)).toEqual({ status: 'unreachable' });
    workspace.reset();
    expect(await participantApi.enter(LINK_CODE)).toEqual({ status: 'unreachable' });
  });
});
