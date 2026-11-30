import { createHmac } from 'crypto';
import { NextResponse } from 'next/server';
import { logRequestEvent, logRequestFailure } from './requestLog';
import { currentWorkerInvocation, type AdmissionIdentity } from './runtime/workerInvocation';
import type {
  AdmissionOutcome,
  ParticipantRateLimitCounter,
  PersistRatePlanRow,
  WorkspaceStorePort,
} from './storage/types';

type ParticipantOperation = 'greeting' | 'interview' | 'transcribe' | 'save';

type ParticipantAuthority = { sessionId?: string; linkId?: string };

type Limit = {
  scope: 'client' | 'session' | 'link' | 'study' | 'researcher';
  maximum: number;
  windowSeconds: number;
};

const LIMITS: Record<ParticipantOperation, Limit[]> = {
  greeting: [
    { scope: 'session', maximum: 3, windowSeconds: 600 },
    { scope: 'client', maximum: 20, windowSeconds: 60 },
    { scope: 'study', maximum: 2_000, windowSeconds: 86_400 },
  ],
  interview: [
    { scope: 'session', maximum: 60, windowSeconds: 3_600 },
    { scope: 'client', maximum: 60, windowSeconds: 3_600 },
    { scope: 'link', maximum: 2_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 5_000, windowSeconds: 86_400 },
    { scope: 'researcher', maximum: 10_000, windowSeconds: 86_400 },
  ],
  // One voice clip (at most 60 seconds) per request, transcribed by Workers AI.
  transcribe: [
    { scope: 'session', maximum: 40, windowSeconds: 3_600 },
    { scope: 'client', maximum: 80, windowSeconds: 3_600 },
    { scope: 'link', maximum: 1_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 1_500, windowSeconds: 86_400 },
  ],
  save: [
    { scope: 'session', maximum: 2, windowSeconds: 86_400 },
    { scope: 'client', maximum: 20, windowSeconds: 3_600 },
    { scope: 'link', maximum: 1_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 2_000, windowSeconds: 86_400 },
  ],
};

/** The one client bucket shared by every request without a usable address. */
const UNKNOWN_CLIENT_ADDRESS = 'unknown';

/** Same floor the workspace store applies to RATE_LIMIT_SALT. */
const MIN_SALT_LENGTH = 32;

/**
 * Participant admission cannot establish a trustworthy client subject.
 * `subrequest`: a Workers subrequest reached a participant limiter (routes
 * refuse these first; this is the fail-closed backstop). `salt-missing`: the
 * installation has no usable RATE_LIMIT_SALT.
 */
export class ParticipantAdmissionError extends Error {
  constructor(readonly reason: 'subrequest' | 'salt-missing') {
    super(`Participant admission refused: ${reason}`);
    this.name = 'ParticipantAdmissionError';
  }
}

// There is no fallback chain: a missing salt fails closed rather than keying
// budgets with another secret or a public constant.
function rateLimitSalt(): string {
  const fromInvocation = currentWorkerInvocation()?.env.RATE_LIMIT_SALT;
  const salt = typeof fromInvocation === 'string' ? fromInvocation : process.env.RATE_LIMIT_SALT;
  if (typeof salt !== 'string' || salt.length < MIN_SALT_LENGTH) {
    throw new ParticipantAdmissionError('salt-missing');
  }
  return salt;
}

const reportedInvocations = new WeakSet<object>();

function reportUnusableIdentity(
  invocation: object | null,
  identity: AdmissionIdentity | null,
  operation: ParticipantOperation,
): void {
  if (invocation) {
    if (reportedInvocations.has(invocation)) return;
    reportedInvocations.add(invocation);
  }
  logRequestEvent({
    event: 'admission.identity',
    reason: identity?.kind === 'unknown' && identity.reason === 'invalid'
      ? 'identity-invalid'
      : 'identity-missing',
    operation,
  });
}

type AdmissionSubject = { salt: string; address: string };

function admissionSubject(operation: ParticipantOperation): AdmissionSubject {
  const salt = rateLimitSalt();
  const invocation = currentWorkerInvocation();
  const identity = invocation?.identity ?? null;
  if (identity?.kind === 'address') return { salt, address: identity.address };
  if (identity?.kind === 'subrequest') throw new ParticipantAdmissionError('subrequest');
  reportUnusableIdentity(invocation, identity, operation);
  return { salt, address: UNKNOWN_CLIENT_ADDRESS };
}

function clientIdentity(subject: AdmissionSubject): string {
  return createHmac('sha256', subject.salt).update(subject.address).digest('hex').slice(0, 24);
}

/**
 * True when the current invocation arrived as a Workers subrequest.
 * Participant greeting, interview, transcription and save refuse these before
 * any provider use or persistence.
 */
export function isSubrequestAdmission(): boolean {
  return currentWorkerInvocation()?.identity?.kind === 'subrequest';
}

function subrequestRefusalResponse(operation?: ParticipantOperation): NextResponse {
  logRequestEvent({
    event: 'admission.identity',
    reason: 'subrequest-rejected',
    ...(operation ? { operation } : {}),
  });
  return NextResponse.json(
    { error: 'Participant requests must come directly from a browser.', retryable: false },
    { status: 403 }
  );
}

/** The 403 a participant route returns for a subrequest, or null to proceed. */
export function participantAdmissionRefusal(operation?: ParticipantOperation): NextResponse | null {
  return isSubrequestAdmission() ? subrequestRefusalResponse(operation) : null;
}

function saveLimitSubject(
  limit: Limit,
  studyId: string,
  identity: string,
  authority: ParticipantAuthority
): string | null {
  if (limit.scope === 'client') return `${studyId}:${identity}`;
  if (limit.scope === 'session') return authority.sessionId ?? null;
  if (limit.scope === 'link') return authority.linkId ?? null;
  if (limit.scope === 'researcher') return studyId;
  return studyId;
}

/**
 * Frozen save-admission plan rows, one per save limit, each keyed
 * `interview-rate:{planId}:{windowStart}`. planId is HMAC-SHA-256 of the
 * salted scope subject, so client addresses never appear in a stored key.
 */
export function getSavePersistRatePlan(
  studyId: string,
  authority: ParticipantAuthority = {},
  nowMs: number = Date.now()
): PersistRatePlanRow[] | null {
  const subject = admissionSubject('save');
  const identity = clientIdentity(subject);
  const nowSeconds = Math.floor(nowMs / 1000);
  const rows: PersistRatePlanRow[] = [];

  for (const limit of LIMITS.save) {
    const scopeSubject = saveLimitSubject(limit, studyId, identity, authority);
    if (!scopeSubject) return null;
    const planId = createHmac('sha256', subject.salt)
      .update(`save:${limit.scope}:${limit.windowSeconds}:${scopeSubject}`)
      .digest('hex');
    const windowStart = Math.floor(nowSeconds / limit.windowSeconds) * limit.windowSeconds;
    rows.push({
      key: `interview-rate:${planId}:${windowStart}`,
      maximum: limit.maximum,
      windowSeconds: limit.windowSeconds,
      windowStart,
    });
  }

  return rows;
}

function limiterUnavailableResponse(): NextResponse {
  return NextResponse.json(
    { error: 'Unable to verify request limits. Please try again later.', retryable: true },
    { status: 503 }
  );
}

function participantAdmissionResponse(outcome: AdmissionOutcome): NextResponse | null {
  if (outcome.status === 'admitted') return null;
  if (outcome.status === 'limited') {
    return NextResponse.json(
      { error: 'Too many AI requests. Please wait before trying again.', retryable: true },
      { status: 429, headers: { 'Retry-After': String(outcome.retryAfterSeconds) } }
    );
  }
  return limiterUnavailableResponse();
}

function incompleteAuthorityResponse(): NextResponse {
  return NextResponse.json(
    { error: 'Participant request authority is incomplete.' },
    { status: 401 }
  );
}

function admissionErrorResponse(error: unknown, operation: ParticipantOperation): NextResponse {
  if (error instanceof ParticipantAdmissionError) {
    if (error.reason === 'subrequest') return subrequestRefusalResponse(operation);
    logRequestEvent({ event: 'route.failure', reason: 'not-configured', operation, status: 503 });
  } else {
    logRequestFailure({ event: 'workspace.store', operation }, error);
  }
  return limiterUnavailableResponse();
}

/**
 * Greeting, interview and transcription admission through the workspace
 * store: 401 incomplete authority, 403 subrequest, 503 missing salt or
 * unusable store, 429 limited.
 */
export async function participantStoreAdmissionResponse(
  studyId: string,
  operation: 'greeting' | 'interview' | 'transcribe',
  store: Pick<WorkspaceStorePort, 'admitParticipantRequest'>,
  authority: ParticipantAuthority = {},
  now: number = Date.now(),
): Promise<NextResponse | null> {
  try {
    const counters = getParticipantRateLimitCounters(studyId, operation, authority);
    if (!counters) return incompleteAuthorityResponse();
    return participantAdmissionResponse(await store.admitParticipantRequest({ operation, counters, now }));
  } catch (error) {
    return admissionErrorResponse(error, operation);
  }
}

export type SavePersistRatePlanDecision =
  | { status: 'planned'; rows: PersistRatePlanRow[] }
  | { status: 'refused'; response: NextResponse };

/**
 * getSavePersistRatePlan with the participant admission refusals mapped to
 * responses (401 incomplete authority, 403 subrequest, 503 missing salt)
 * instead of thrown.
 */
export function savePersistRatePlanOrResponse(
  studyId: string,
  authority: ParticipantAuthority = {},
  nowMs: number = Date.now()
): SavePersistRatePlanDecision {
  let rows: PersistRatePlanRow[] | null;
  try {
    rows = getSavePersistRatePlan(studyId, authority, nowMs);
  } catch (error) {
    if (!(error instanceof ParticipantAdmissionError)) throw error;
    return { status: 'refused', response: admissionErrorResponse(error, 'save') };
  }
  if (!rows) return { status: 'refused', response: incompleteAuthorityResponse() };
  return { status: 'planned', rows };
}

export function getParticipantRateLimitCounters(
  studyId: string,
  operation: ParticipantOperation,
  authority: ParticipantAuthority = {}
): ParticipantRateLimitCounter[] | null {
  const identity = clientIdentity(admissionSubject(operation));
  const counters: ParticipantRateLimitCounter[] = [];

  for (const limit of LIMITS[operation]) {
    const subject = limit.scope === 'client'
      ? `${studyId}:${identity}`
      : limit.scope === 'session'
        ? authority.sessionId
        : limit.scope === 'link'
          ? authority.linkId
          : limit.scope === 'researcher'
            ? studyId
            : studyId;
    if (!subject) return null;
    counters.push({
      key: `rate-limit:${operation}:${limit.scope}:${limit.windowSeconds}:${subject}`,
      maximum: limit.maximum,
      windowSeconds: limit.windowSeconds,
    });
  }

  return counters;
}
