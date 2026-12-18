// @vitest-environment node

import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  getParticipantRateLimitCounters,
  isSubrequestAdmission,
  ParticipantAdmissionError,
  participantAdmissionRefusal,
} from '@/lib/rateLimit';
import type { AdmissionIdentity } from '@/lib/runtime/workerInvocation';
import { clearInvocation, installInvocation } from '../fixtures/workerRuntime';

const SALT = 'synthetic-rate-limit-salt-0123456789abcdef';
const AUTHORITY = { sessionId: 'session-a', linkId: 'link-a' };

function bucket(salt: string, address: string): string {
  return createHmac('sha256', salt).update(address).digest('hex').slice(0, 24);
}

function clientKey(operation: 'greeting' | 'interview' | 'transcribe' | 'save' = 'interview'): string {
  const counters = getParticipantRateLimitCounters('study-a', operation, AUTHORITY);
  const key = counters?.find(counter => counter.key.includes(':client:'))?.key;
  if (!key) throw new Error('client counter missing');
  return key.slice(key.lastIndexOf(':') + 1);
}

function enterWorker(identity: AdmissionIdentity | null, env: Record<string, unknown> = { RATE_LIMIT_SALT: SALT }) {
  installInvocation(env, identity);
}

type ConsoleSpy = MockInstance<(...args: unknown[]) => void>;

function loggedEvents(spy: ConsoleSpy): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map(call => call[0])
    .filter((line): line is string => typeof line === 'string')
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

let errorSpy: ConsoleSpy;

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubEnv('RATE_LIMIT_SALT', '');
  vi.stubEnv('PARTICIPANT_TOKEN_SECRET', '');
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

describe('admission identity', () => {
  // The limiter takes no request: a forwarding header cannot reach a budget key.
  it('keys the client budget by the invocation address', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    expect(clientKey()).toBe(bucket(SALT, '203.0.113.9'));
    expect(clientKey('greeting')).toBe(bucket(SALT, '203.0.113.9'));
    expect(clientKey('save')).toBe(bucket(SALT, '203.0.113.9'));
    expect(loggedEvents(errorSpy)).toEqual([]);
  });

  it('builds participant counters in policy order for shared-IP workshops, with a hashed client subject and no dead researcher scope', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    const counters = getParticipantRateLimitCounters('study-a', 'interview', AUTHORITY) ?? [];
    expect(counters.map(counter => [counter.maximum, counter.windowSeconds])).toEqual([
      [60, 3_600], [3_000, 3_600], [5_000, 86_400], [10_000, 86_400],
    ]);
    expect(counters[0].key).toBe('rate-limit:interview:session:3600:session-a');
    expect(counters[1].key).toMatch(/^rate-limit:interview:client:3600:study-a:[a-f0-9]{24}$/);
    expect(counters[1].key).not.toContain('203.0.113.9');
    expect(counters[2].key).toBe('rate-limit:interview:link:86400:link-a');
    expect(counters[3].key).toBe('rate-limit:interview:study:86400:study-a');
    expect(counters.some(counter => counter.key.includes(':researcher:'))).toBe(false);

    expect(getParticipantRateLimitCounters('study-a', 'greeting', AUTHORITY)?.map(c => [c.maximum, c.windowSeconds])).toEqual([
      [3, 600], [200, 60], [3_000, 86_400],
    ]);
    expect(getParticipantRateLimitCounters('study-a', 'transcribe', AUTHORITY)?.map(c => [c.maximum, c.windowSeconds])).toEqual([
      [40, 3_600], [2_000, 3_600], [3_000, 86_400], [5_000, 86_400],
    ]);
    expect(getParticipantRateLimitCounters('study-a', 'save', AUTHORITY)?.map(c => [c.maximum, c.windowSeconds])).toEqual([
      [2, 86_400], [200, 3_600], [1_500, 86_400], [3_000, 86_400],
    ]);
  });

  it('a missing identity uses the salted unknown bucket and reports it once per invocation', () => {
    enterWorker({ kind: 'unknown', reason: 'missing' });

    expect(clientKey('interview')).toBe(bucket(SALT, 'unknown'));
    expect(clientKey('greeting')).toBe(bucket(SALT, 'unknown'));
    expect(getParticipantRateLimitCounters('study-a', 'save', AUTHORITY)).toHaveLength(4);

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
    expect(() => getParticipantRateLimitCounters('study-a', 'save', AUTHORITY))
      .toThrow(ParticipantAdmissionError);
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

  it('incomplete authority returns null instead of dropping a required scope', () => {
    enterWorker({ kind: 'address', address: '203.0.113.9' });
    expect(getParticipantRateLimitCounters('study-a', 'interview', { sessionId: 'session-a' })).toBeNull();
    expect(getParticipantRateLimitCounters('study-a', 'save', { linkId: 'link-a' })).toBeNull();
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
