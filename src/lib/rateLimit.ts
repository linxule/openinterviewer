import { createHmac } from 'crypto';
import { NextResponse } from 'next/server';
import { logRequestEvent } from './requestLog';
import { currentWorkerInvocation, type AdmissionIdentity } from './runtime/workerInvocation';
import type { ParticipantRateLimitCounter } from './storage/types';

export type ParticipantOperation = 'greeting' | 'interview' | 'transcribe' | 'speak' | 'save';

type ParticipantAuthority = { sessionId?: string; linkId?: string };

type Limit = {
  scope: 'client' | 'session' | 'link' | 'study';
  maximum: number;
  windowSeconds: number;
};

// Sized so 100–150+ concurrent participants sharing one NAT address succeed
// while per-session, per-link and per-study caps bound spend and abuse.
const LIMITS: Record<ParticipantOperation, Limit[]> = {
  greeting: [
    { scope: 'session', maximum: 3, windowSeconds: 600 },
    { scope: 'client', maximum: 200, windowSeconds: 60 },
    { scope: 'study', maximum: 3_000, windowSeconds: 86_400 },
  ],
  interview: [
    { scope: 'session', maximum: 60, windowSeconds: 3_600 },
    { scope: 'client', maximum: 3_000, windowSeconds: 3_600 },
    { scope: 'link', maximum: 5_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 10_000, windowSeconds: 86_400 },
  ],
  // One voice clip (at most 60 seconds) per request, transcribed by Workers AI or the study's provider.
  transcribe: [
    { scope: 'session', maximum: 40, windowSeconds: 3_600 },
    { scope: 'client', maximum: 2_000, windowSeconds: 3_600 },
    { scope: 'link', maximum: 3_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 5_000, windowSeconds: 86_400 },
  ],
  // Spoken interviewer questions synthesized per turn.
  speak: [
    { scope: 'session', maximum: 60, windowSeconds: 3_600 },
    { scope: 'client', maximum: 3_000, windowSeconds: 3_600 },
    { scope: 'link', maximum: 5_000, windowSeconds: 86_400 },
    { scope: 'study', maximum: 10_000, windowSeconds: 86_400 },
  ],
  save: [
    { scope: 'session', maximum: 2, windowSeconds: 86_400 },
    { scope: 'client', maximum: 200, windowSeconds: 3_600 },
    { scope: 'link', maximum: 1_500, windowSeconds: 86_400 },
    { scope: 'study', maximum: 3_000, windowSeconds: 86_400 },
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
 * Participant routes refuse these before any provider use or persistence.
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

function limitSubject(
  limit: Limit,
  studyId: string,
  identity: string,
  authority: ParticipantAuthority
): string | null {
  if (limit.scope === 'client') return `${studyId}:${identity}`;
  if (limit.scope === 'session') return authority.sessionId ?? null;
  if (limit.scope === 'link') return authority.linkId ?? null;
  return studyId;
}

export function getParticipantRateLimitCounters(
  studyId: string,
  operation: ParticipantOperation,
  authority: ParticipantAuthority = {}
): ParticipantRateLimitCounter[] | null {
  const identity = clientIdentity(admissionSubject(operation));
  const counters: ParticipantRateLimitCounter[] = [];

  for (const limit of LIMITS[operation]) {
    const subject = limitSubject(limit, studyId, identity, authority);
    if (!subject) return null;
    counters.push({
      key: `rate-limit:${operation}:${limit.scope}:${limit.windowSeconds}:${subject}`,
      maximum: limit.maximum,
      windowSeconds: limit.windowSeconds,
    });
  }

  return counters;
}
