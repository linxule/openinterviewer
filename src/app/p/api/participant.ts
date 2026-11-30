// What every route under /p/api shares: the gate each request passes, the
// signed offer a consent page carries, the session cookie set when it is
// accepted, the session behind a request, and a store reply as the response
// the page reads. The page reads `status` in the body; the HTTP status is for
// logs and caches.

import * as jose from 'jose';
import { NextResponse } from 'next/server';
import {
  getCookieValue,
  getParticipantSessionCookieName,
  getParticipantSigningSecret,
  PARTICIPANT_AUDIENCE,
  PARTICIPANT_SESSION_COOKIE_NAME,
  PARTICIPANT_SESSION_HEADER_NAME,
  PARTICIPANT_TOKEN_TYPE,
  TOKEN_ISSUER,
} from '@/lib/auth';
import { PARTICIPANT_INTERVIEW_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import type { Session, Turn } from '@/lib/conversation/types';
import { sha256Hex } from '@/lib/digest';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { noStoreJson } from '@/lib/noStoreJson';
import { getParticipantRateLimitCounters, ParticipantAdmissionError, participantAdmissionRefusal } from '@/lib/rateLimit';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import type { Budget, Held, WorkspaceMethods } from '@/lib/storage/methods';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import { linkStorageFailureResponse } from '@/lib/storeResponses';
import { PARTICIPANT_SESSION_HANDLE_PATTERN } from '@/services/participantHeaders';
import type { ShownTurn } from '@/services/participantApi';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/**
 * Every /p/api route runs inside this: a not-ready installation and a Workers
 * subrequest are refused first, and a store or limiter that cannot be built
 * answers as an unavailable store does.
 */
export async function participantRoute(
  route: string,
  request: Request,
  run: (methods: WorkspaceMethods) => Promise<NextResponse>,
): Promise<NextResponse> {
  const refused = deploymentNotReadyResponse(route) ?? participantAdmissionRefusal();
  if (refused) return refused;
  try {
    return await run(createDurableWorkspaceMethods(durableWorkspaceSettings()));
  } catch (error) {
    const unavailable = error instanceof WorkspaceStoreUnavailableError || error instanceof ParticipantAdmissionError;
    const status = unavailable ? 503 : 500;
    logRequestFailure({
      event: 'route.failure',
      route,
      method: request.method,
      status,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ status: 'unavailable', retryable: true }, status);
  }
}

// ---------- Replies as responses ----------

type Shared = Held | { status: 'unavailable' } | { status: 'ambiguous' } | { status: 'invalid' };

/**
 * A reply every method shares, none of them an outcome of the method itself:
 * the store is held or unreachable, a write's answer was lost, or the store
 * refused an input the route let through.
 */
export function isShared<Reply extends { status: string }>(reply: Reply): reply is Extract<Reply, Shared> {
  return reply.status === 'held' || reply.status === 'unavailable' || reply.status === 'ambiguous' || reply.status === 'invalid';
}

export function sharedResponse(route: string, reply: Shared): NextResponse {
  if (reply.status === 'invalid') return malformed();
  if (reply.status === 'held') {
    return workspaceHeldResponse({ route, reason: reply.reason, ...PARTICIPANT_INTERVIEW_HELD_COPY, body: { status: 'held' } });
  }
  return linkStorageFailureResponse(reply, 'participant', { status: reply.status }, NO_STORE)!;
}

/** `http` gives every status of the body its HTTP status: a reply added to a method does not compile until it has one. */
export function replied<Body extends { status: string }>(body: Body, http: Record<Body['status'], number>): NextResponse {
  const retryAfter = (body as { retryAfterSeconds?: number }).retryAfterSeconds;
  return noStoreJson(
    body,
    http[body.status as Body['status']],
    retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) },
  );
}

/** The request is not one the route or the store takes. A page that sent it is out of step with the session and reads its state. */
export const malformed = () => noStoreJson({ status: 'malformed' }, 400);
export const noSession = () => noStoreJson({ status: 'no-session' }, 401);

/** What the interviewer reported about an answer stays on the server. */
export function shown(turns: Turn[]): ShownTurn[] {
  return turns.map((turn) => ({
    seq: turn.seq,
    at: turn.at,
    role: turn.role,
    text: turn.text,
    ...(turn.role === 'participant' ? { messageId: turn.messageId } : {}),
  }));
}

// ---------- The offer ----------

const OFFER_AUDIENCE = 'openinterviewer:participant-offer';
const OFFER_TYPE = 'participant-offer';
/** A consent page left open longer than this is read again before it is accepted. */
const OFFER_SECONDS = 24 * 60 * 60;

export type Offer = {
  /** The id the session takes if the page is accepted; a second accept of the same offer is the same session. */
  sessionId: string;
  linkId: string;
  studyId: string;
  revision: number;
  languages: InterviewLanguage[];
};

export async function signOffer(offer: Offer): Promise<string> {
  const { sessionId, ...claims } = offer;
  return new jose.SignJWT({ type: OFFER_TYPE, ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(TOKEN_ISSUER)
    .setAudience(OFFER_AUDIENCE)
    .setJti(sessionId)
    .setIssuedAt()
    .setExpirationTime(`${OFFER_SECONDS}s`)
    .sign(getParticipantSigningSecret());
}

/** The offer this installation signed, or null for anything else, an expired one included. */
export async function readOffer(token: unknown): Promise<Offer | null> {
  if (typeof token !== 'string') return null;
  try {
    const { payload } = await jose.jwtVerify(token, getParticipantSigningSecret(), {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: OFFER_AUDIENCE,
    });
    if (payload.type !== OFFER_TYPE) return null;
    const { jti, linkId, studyId, revision, languages } = payload as jose.JWTPayload & Omit<Offer, 'sessionId'>;
    return { sessionId: jti!, linkId, studyId, revision, languages };
  } catch {
    return null;
  }
}

// ---------- The session ----------

/** 5.x session tokens are version 1 on the same secret and audience: neither side accepts the other's. */
const SESSION_TOKEN_VERSION = 2;

export type ParticipantSession = {
  /** The tab's selector for its cookie; the store knows the session by this id's digest. */
  handle: string;
  digest: string;
  studyId: string;
  linkId: string;
};

/** Sets the HttpOnly cookie that is the participant's authority for `session`; it expires when the session must have ended. */
export async function setSessionCookie(response: NextResponse, handle: string, session: Session): Promise<void> {
  const token = await new jose.SignJWT({
    type: PARTICIPANT_TOKEN_TYPE,
    version: SESSION_TOKEN_VERSION,
    studyId: session.studyId,
    linkId: session.linkId,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(TOKEN_ISSUER)
    .setAudience(PARTICIPANT_AUDIENCE)
    .setJti(handle)
    .setIssuedAt()
    .setExpirationTime(Math.floor(session.endsBy / 1000))
    .sign(getParticipantSigningSecret());
  response.cookies.set(getParticipantSessionCookieName(handle), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/p',
    expires: new Date(session.endsBy),
  });
}

async function sessionFrom(token: string, handle: string): Promise<ParticipantSession | null> {
  try {
    const { payload } = await jose.jwtVerify(token, getParticipantSigningSecret(), {
      algorithms: ['HS256'],
      issuer: TOKEN_ISSUER,
      audience: PARTICIPANT_AUDIENCE,
    });
    if (payload.type !== PARTICIPANT_TOKEN_TYPE || payload.version !== SESSION_TOKEN_VERSION || payload.jti !== handle) return null;
    const { studyId, linkId } = payload as jose.JWTPayload & Pick<ParticipantSession, 'studyId' | 'linkId'>;
    return { handle, digest: await sha256Hex(handle), studyId, linkId };
  } catch {
    return null;
  }
}

/** The session the request's handle and cookie name together, or null. */
export async function participantSession(request: Request): Promise<ParticipantSession | null> {
  const handle = request.headers.get(PARTICIPANT_SESSION_HEADER_NAME);
  if (handle === null || !PARTICIPANT_SESSION_HANDLE_PATTERN.test(handle)) return null;
  const token = getCookieValue(request, getParticipantSessionCookieName(handle));
  return token === null ? null : sessionFrom(token, handle);
}

/** Every session this browser still holds a cookie for, whatever link it began on. */
export async function presentedSessions(request: Request): Promise<ParticipantSession[]> {
  const prefix = `${PARTICIPANT_SESSION_COOKIE_NAME}-`;
  const cookies = (request.headers.get('Cookie') ?? '').split(';').map((cookie) => cookie.trim());
  const sessions = await Promise.all(cookies.map((cookie) => {
    const separator = cookie.indexOf('=');
    const name = cookie.slice(0, separator);
    if (separator < 0 || !name.startsWith(prefix)) return null;
    const handle = name.slice(prefix.length);
    return PARTICIPANT_SESSION_HANDLE_PATTERN.test(handle) ? sessionFrom(cookie.slice(separator + 1), handle) : null;
  }));
  return sessions.filter((session) => session !== null);
}

/** The participant limits a step is charged against, keyed by this client, session, link and study. */
export function budgetFor(
  session: Pick<ParticipantSession, 'handle' | 'studyId' | 'linkId'>,
  operation: Parameters<typeof getParticipantRateLimitCounters>[1],
): Budget {
  return { counters: getParticipantRateLimitCounters(session.studyId, operation, { sessionId: session.handle, linkId: session.linkId })! };
}
