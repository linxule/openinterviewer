// @vitest-environment node

import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  getParticipantRateLimitCounters,
  getSavePersistRatePlan,
  isSubrequestAdmission,
  ParticipantAdmissionError,
  participantAdmissionRefusal,
  participantStoreAdmissionResponse,
  savePersistRatePlanOrResponse,
} from '@/lib/rateLimit';
import type { AdmissionInput, AdmissionOutcome } from '@/lib/storage/types';
import {
  WORKER_INVOCATION_ACCESSOR,
  type AdmissionIdentity,
  type WorkerInvocation,
} from '@/lib/runtime/workerInvocation';

const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';
const AUTHORITY = { sessionId: 'session-a', linkId: 'link-a' };

type AccessorGlobal = { [WORKER_INVOCATION_ACCESSOR]?: () => WorkerInvocation | null };

function bucket(salt: string, address: string): string {
  return createHmac('sha256', salt).update(address).digest('hex').slice(0, 24);
}

function clientKey(operation: 'greeting' | 'interview' = 'interview'): string {
  const counters = getParticipantRateLimitCounters('study-a', operation, AUTHORITY);
  const key = counters?.find(counter => counter.key.includes(':client:'))?.key;
  if (!key) throw new Error('client counter missing');
  return key.slice(key.lastIndexOf(':') + 1);
}

function enterWorker(identity: AdmissionIdentity | null, env: Record<string, unknown> = { RATE_LIMIT_SALT: SALT }) {
  const invocation: WorkerInvocation = { env, identity, source: 'fetch' };
  (globalThis as AccessorGlobal)[WORKER_INVOCATION_ACCESSOR] = () => invocation;
  return invocation;
}

type ConsoleSpy = MockInstance<(...args: unknown[]) => void>;

function loggedEvents(spy: ConsoleSpy): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map(call => call[0])
    .filter((line): line is string => typeof line === 'string')
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

function admissionStore(outcome: AdmissionOutcome | Error = { status: 'admitted' }) {
  const admitMock = vi.fn<(input: AdmissionInput) => Promise<AdmissionOutcome>>(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return { store: { admitParticipantRequest: admitMock }, admitMock };
}

let errorSpy: ConsoleSpy;

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubEnv('RATE_LIMIT_SALT', '');
  vi.stubEnv('PARTICIPANT_TOKEN_SECRET', '');
});

afterEach(() => {
  delete (globalThis as AccessorGlobal)[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
});

describe('admission identity', () => {
  // The limiter takes no request: a forwarding header cannot reach a budget key.
  it('keys the client budget by the invocation address', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    expect(clientKey()).toBe(bucket(SALT, '203.0.113.9'));
    expect(clientKey('greeting')).toBe(bucket(SALT, '203.0.113.9'));
    expect(loggedEvents(errorSpy)).toEqual([]);
  });

  it('builds the interview counters in policy order, with a hashed client subject', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const counters = getParticipantRateLimitCounters('study-a', 'interview', AUTHORITY) ?? [];
    expect(counters.map(counter => [counter.maximum, counter.windowSeconds])).toEqual([
      [60, 3_600], [60, 3_600], [2_000, 86_400], [5_000, 86_400], [10_000, 86_400],
    ]);
    expect(counters[0].key).toBe('rate-limit:interview:session:3600:session-a');
    expect(counters[1].key).toMatch(/^rate-limit:interview:client:3600:study-a:[a-f0-9]{24}$/);
    expect(counters[1].key).not.toContain('203.0.113.9');
    expect(counters[2].key).toBe('rate-limit:interview:link:86400:link-a');
    expect(counters[3].key).toBe('rate-limit:interview:study:86400:study-a');
    // One researcher per installation: the widest scope is the study's.
    expect(counters[4].key).toBe('rate-limit:interview:researcher:86400:study-a');
  });

  it('a missing identity uses the salted unknown bucket and reports it once per invocation', () => {
    enterWorker({ kind: 'unknown', reason: 'missing' });

    expect(clientKey('interview')).toBe(bucket(SALT, 'unknown'));
    expect(clientKey('greeting')).toBe(bucket(SALT, 'unknown'));
    const plan = getSavePersistRatePlan('study-a', AUTHORITY);
    expect(plan).toHaveLength(4);

    const events = loggedEvents(errorSpy);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event: 'admission.identity', reason: 'identity-missing', operation: 'interview' });
  });

  it('an invalid identity uses the same unknown bucket and reports identity-invalid', () => {
    enterWorker({ kind: 'unknown', reason: 'invalid' });
    expect(clientKey('greeting')).toBe(bucket(SALT, 'unknown'));
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'admission.identity', reason: 'identity-invalid', operation: 'greeting' }),
    ]);
  });

  it('an absent invocation context is treated as a missing identity', () => {
    vi.stubEnv('RATE_LIMIT_SALT', SALT);
    expect(clientKey()).toBe(bucket(SALT, 'unknown'));
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'admission.identity', reason: 'identity-missing' }),
    ]);
  });

  it('RATE_LIMIT_SALT is mandatory: no participant-secret or constant fallback', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' }, {});
    vi.stubEnv('PARTICIPANT_TOKEN_SECRET', 'participant-secret-that-must-not-be-used-0123456789');

    expect(() => getParticipantRateLimitCounters('study-a', 'interview', AUTHORITY))
      .toThrow(ParticipantAdmissionError);
    expect(() => getSavePersistRatePlan('study-a', AUTHORITY)).toThrow(ParticipantAdmissionError);
  });

  it('a salt shorter than the workspace minimum is refused like a missing one', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' }, { RATE_LIMIT_SALT: 'too-short' });
    expect(() => getParticipantRateLimitCounters('study-a', 'greeting', AUTHORITY))
      .toThrow(ParticipantAdmissionError);
  });

  it('the invocation env supplies the salt when the process env does not', () => {
    enterWorker({ kind: 'address', address: '2001:0db8:0000:0000:0000:0000:0000:0001' });
    expect(clientKey()).toBe(bucket(SALT, '2001:0db8:0000:0000:0000:0000:0000:0001'));
  });

  it('the save plan keys every row with the salt and the invocation address', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const nowMs = 1_700_000_123_000;
    const plan = getSavePersistRatePlan('study-a', AUTHORITY, nowMs);
    const clientSubject = `study-a:${bucket(SALT, '203.0.113.9')}`;
    const clientPlanId = createHmac('sha256', SALT).update(`save:client:3600:${clientSubject}`).digest('hex');
    expect(plan?.[1]).toEqual({
      key: `interview-rate:${clientPlanId}:${Math.floor(nowMs / 1000 / 3600) * 3600}`,
      maximum: 20,
      windowSeconds: 3_600,
      windowStart: Math.floor(nowMs / 1000 / 3600) * 3600,
    });
    expect(plan?.every(row => row.key.startsWith('interview-rate:'))).toBe(true);
  });

  it('a Workers subrequest is refused with 403 before any budget or provider use', async () => {
    enterWorker({ kind: 'subrequest' });
    expect(isSubrequestAdmission()).toBe(true);

    const refusal = participantAdmissionRefusal('interview');
    expect(refusal?.status).toBe(403);
    expect(await refusal?.json()).toEqual({
      error: 'Participant requests must come directly from a browser.',
      retryable: false,
    });

    expect(() => getParticipantRateLimitCounters('study-a', 'interview', AUTHORITY))
      .toThrow(ParticipantAdmissionError);
    expect(() => getSavePersistRatePlan('study-a', AUTHORITY)).toThrow(ParticipantAdmissionError);
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'admission.identity', reason: 'subrequest-rejected', operation: 'interview' }),
    ]);
  });

  it('outside a subrequest nothing is refused up front', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    expect(isSubrequestAdmission()).toBe(false);
    expect(participantAdmissionRefusal('greeting')).toBeNull();
  });
});

describe('participant admission through the workspace store', () => {
  it('a Workers subrequest is refused with 403 before the store is consulted', async () => {
    enterWorker({ kind: 'subrequest' });
    const { store, admitMock } = admissionStore();
    const response = await participantStoreAdmissionResponse('study-a', 'interview', store, AUTHORITY);
    expect(response?.status).toBe(403);
    expect(await response?.json()).toEqual({
      error: 'Participant requests must come directly from a browser.',
      retryable: false,
    });
    expect(admitMock).not.toHaveBeenCalled();
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'admission.identity', reason: 'subrequest-rejected', operation: 'interview' }),
    ]);
  });

  it('a missing salt fails closed with 503 before the store is consulted', async () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' }, {});
    const { store, admitMock } = admissionStore();
    const response = await participantStoreAdmissionResponse('study-a', 'greeting', store, AUTHORITY);
    expect(response?.status).toBe(503);
    expect(await response?.json()).toEqual({
      error: 'Unable to verify request limits. Please try again later.',
      retryable: true,
    });
    expect(admitMock).not.toHaveBeenCalled();
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'route.failure', reason: 'not-configured', operation: 'greeting', status: 503 }),
    ]);
  });

  it('passes the counters to the store and maps every outcome to one HTTP answer', async () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const { store, admitMock } = admissionStore();
    expect(await participantStoreAdmissionResponse('study-a', 'interview', store, AUTHORITY, 1_234)).toBeNull();
    expect(admitMock).toHaveBeenCalledWith({
      operation: 'interview',
      counters: getParticipantRateLimitCounters('study-a', 'interview', AUTHORITY),
      now: 1_234,
    });

    const limited = await participantStoreAdmissionResponse(
      'study-a', 'interview',
      admissionStore({ status: 'limited', rejectedIndex: 1, retryAfterSeconds: 9 }).store, AUTHORITY,
    );
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get('Retry-After')).toBe('9');
    expect(await limited?.json()).toEqual({
      error: 'Too many AI requests. Please wait before trying again.',
      retryable: true,
    });
    for (const outcome of [{ status: 'held', reason: 'maintenance' }, { status: 'unavailable' }] as const) {
      const refused = await participantStoreAdmissionResponse(
        'study-a', 'interview', admissionStore(outcome).store, AUTHORITY,
      );
      expect(refused?.status).toBe(503);
    }
  });

  it('incomplete authority is 401 and a throwing store fails closed with 503', async () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const { store, admitMock } = admissionStore();
    const incomplete = await participantStoreAdmissionResponse('study-a', 'interview', store, { sessionId: 'session-a' });
    expect(incomplete?.status).toBe(401);
    expect(admitMock).not.toHaveBeenCalled();

    const failing = await participantStoreAdmissionResponse(
      'study-a', 'greeting', admissionStore(new Error('binding lost')).store, AUTHORITY,
    );
    expect(failing?.status).toBe(503);
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'workspace.store', operation: 'greeting', errorType: 'Error' }),
    ]);
    expect(JSON.stringify(loggedEvents(errorSpy))).not.toContain('binding lost');
  });
});

describe('save rate plan decision', () => {
  it('a Workers subrequest save is refused with 403 instead of throwing', async () => {
    enterWorker({ kind: 'subrequest' });
    const decision = savePersistRatePlanOrResponse('study-a', AUTHORITY);
    expect(decision.status).toBe('refused');
    if (decision.status !== 'refused') return;
    expect(decision.response.status).toBe(403);
    expect(await decision.response.json()).toEqual({
      error: 'Participant requests must come directly from a browser.',
      retryable: false,
    });
    expect(loggedEvents(errorSpy)).toEqual([
      expect.objectContaining({ event: 'admission.identity', reason: 'subrequest-rejected', operation: 'save' }),
    ]);
  });

  it('a missing salt refuses the save with 503', async () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' }, {});
    const decision = savePersistRatePlanOrResponse('study-a', AUTHORITY);
    expect(decision.status).toBe('refused');
    if (decision.status !== 'refused') return;
    expect(decision.response.status).toBe(503);
    expect(await decision.response.json()).toEqual({
      error: 'Unable to verify request limits. Please try again later.',
      retryable: true,
    });
  });

  it('incomplete authority is 401; a usable identity returns the same rows as getSavePersistRatePlan', async () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const incomplete = savePersistRatePlanOrResponse('study-a', { sessionId: 'session-a' });
    expect(incomplete.status === 'refused' && incomplete.response.status).toBe(401);

    const nowMs = 1_700_000_123_000;
    expect(savePersistRatePlanOrResponse('study-a', AUTHORITY, nowMs)).toEqual({
      status: 'planned',
      rows: getSavePersistRatePlan('study-a', AUTHORITY, nowMs),
    });
  });
});
