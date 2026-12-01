// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRequestId,
  logRequestEvent,
  logRequestFailure,
} from '@/lib/requestLog';

const BANNED = [
  'message',
  'stack',
  'body',
  'cookie',
  'token',
  'prompt',
  'transcript',
  'sess_handle_ABCDEFG123',
  'sk-abc',
  'AIza',
  'rediss://',
  'redis://',
];

function parseLogged(spy: ReturnType<typeof vi.spyOn>): Record<string, unknown> {
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy.mock.calls[0]).toHaveLength(1);
  return JSON.parse(String(spy.mock.calls[0][0])) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createRequestId', () => {
  it('reuses a presented UUID v4 and otherwise mints one', () => {
    const presented = '550e8400-e29b-41d4-a716-446655440000';
    expect(createRequestId(presented)).toBe(presented);
    expect(createRequestId(`  ${presented}  `)).toBe(presented);

    const mintedFromInvalid = createRequestId('not-a-uuid');
    expect(mintedFromInvalid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(mintedFromInvalid).not.toBe('not-a-uuid');

    const mintedFromV1 = createRequestId('123e4567-e89b-12d3-a456-426614174000');
    expect(mintedFromV1).not.toBe('123e4567-e89b-12d3-a456-426614174000');
    expect(createRequestId(null)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  });
});

describe('logRequestEvent allowlist', () => {
  it('drops banned keys, nested values, and non-allowlisted events/reasons', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const leaked = {
      event: 'workspace.store',
      errorType: 'Error',
      reason: 'unavailable',
      message: 'api key sk-abc transcript hello cookie=abc token=xyz',
      stack: 'Error: api key sk-abc',
      body: '{"prompt":"tell me a secret"}',
      cookie: 'session=sess_handle_ABCDEFG123',
      token: 'sk-abc',
      prompt: 'interview prompt',
      transcript: 'participant transcript hello',
      sessionHandle: 'sess_handle_ABCDEFG123',
      redisUrl: 'rediss://default:secret@example.upstash.io:6379',
      apiKey: 'AIzaSyLeak',
      nested: { token: 'sk-abc', cookie: 'abc' },
      list: ['sk-abc'],
      cause: new Error('sk-abc'),
    };

    logRequestEvent(leaked as unknown as Parameters<typeof logRequestEvent>[0]);

    const payload = parseLogged(spy);
    expect(Object.keys(payload).sort()).toEqual(['errorType', 'event', 'reason', 'ts'].sort());
    expect(payload.event).toBe('workspace.store');
    expect(payload.errorType).toBe('Error');
    expect(payload.reason).toBe('unavailable');
    expect(typeof payload.ts).toBe('number');
    const serialized = JSON.stringify(spy.mock.calls);
    for (const banned of BANNED) {
      expect(serialized).not.toContain(banned);
    }
    expect(serialized).not.toContain('AIzaSyLeak');
  });

  it('passes numeric status and durationMs fields and drops stowaway fields', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({
      event: 'route.failure',
      requestId: '550e8400-e29b-41d4-a716-446655440000',
      route: '/api/studies/[id]/ask',
      status: 500,
      durationMs: 42,
      // Never allowlisted: anything that could carry participant speech or removed 5.x fields.
      refsOffered: 3,
      refsLocated: 1,
      quote: 'the participant said something',
      turnText: 'transcript content',
    } as unknown as Parameters<typeof logRequestEvent>[0]);

    const payload = parseLogged(spy);
    expect(payload.event).toBe('route.failure');
    expect(payload.status).toBe(500);
    expect(payload.durationMs).toBe(42);
    expect(payload).not.toHaveProperty('refsOffered');
    expect(payload).not.toHaveProperty('refsLocated');
    expect(payload).not.toHaveProperty('quote');
    expect(payload).not.toHaveProperty('turnText');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('participant said');
  });

  it('rejects non-numeric values in numeric fields (status, durationMs, ts)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({
      event: 'route.failure',
      status: 'a quote that leaked into a numeric field',
      durationMs: NaN,
    } as unknown as Parameters<typeof logRequestEvent>[0]);

    const payload = parseLogged(spy);
    expect(payload.event).toBe('route.failure');
    expect(payload).not.toHaveProperty('status');
    expect(payload).not.toHaveProperty('durationMs');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('leaked');
  });

  it('accepts the corrupt-record reason', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({ event: 'workspace.store', reason: 'corrupt-record', status: 503 });
    const payload = parseLogged(spy);
    expect(payload.reason).toBe('corrupt-record');
    expect(payload.status).toBe(503);
  });

  it.each([
    'analysis.job',
    'workspace.store',
    'admission.identity',
    'operator.action',
  ])('accepts the Cloudflare event %s', (event) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({ event, operation: 'claim', status: 409 });
    expect(parseLogged(spy)).toMatchObject({ event, operation: 'claim', status: 409 });
  });

  it.each([
    'binding-missing',
    'schema-unsupported',
    'epoch-mismatch',
    'generation-stale',
    'claim-lost',
    'unknown-outcome',
    'identity-missing',
    'identity-invalid',
    'subrequest-rejected',
    'maintenance-hold',
    'dispatch-exhausted',
    'lease-expired',
    'queue-send-failed',
    'dead-letter',
    'workspace-identity-mismatch',
    'message-invalid',
    'provider-key-missing',
  ])('accepts the Cloudflare reason %s', (reason) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({ event: 'analysis.job', reason });
    expect(parseLogged(spy).reason).toBe(reason);
  });

  it('keeps Cloudflare events closed to addresses, message bodies and extra fields', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({
      event: 'admission.identity',
      reason: 'identity-invalid',
      address: '203.0.113.7',
      cfConnectingIp: '203.0.113.7',
      body: '{"interviewId":"iv_secret"}',
      workspaceId: 'ws_0123456789abcdef0123456789abcdef',
    } as unknown as Parameters<typeof logRequestEvent>[0]);

    const payload = parseLogged(spy);
    expect(Object.keys(payload).sort()).toEqual(['event', 'reason', 'ts']);
    const serialized = JSON.stringify(spy.mock.calls);
    expect(serialized).not.toContain('203.0.113.7');
    expect(serialized).not.toContain('iv_secret');
    expect(serialized).not.toContain('ws_0123');
  });

  it('rejects unknown event names and unknown reasons', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logRequestEvent({ event: 'study.123@example.com', reason: 'please retry later' });
    expect(spy).not.toHaveBeenCalled();

    logRequestEvent({ event: 'route.failure', reason: 'user-facing copy', errorType: 'Error' });
    const payload = parseLogged(spy);
    expect(payload.event).toBe('route.failure');
    expect(payload).not.toHaveProperty('reason');
  });
});

describe('logRequestFailure', () => {
  it('emits once per Error and never prints banned substrings from the Error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const err = new Error('api key sk-abc transcript hello cookie=abc token=xyz');
    (err as Error & { body?: string }).body = 'prompt transcript cookie=abc';

    expect(logRequestFailure({ event: 'workspace.store' }, err)).toBe(true);
    expect(logRequestFailure({ event: 'workspace.store' }, err)).toBe(false);
    expect(logRequestFailure({ event: 'route.failure', route: '/api/rpc' }, err)).toBe(false);

    const payload = parseLogged(spy);
    expect(payload).toMatchObject({
      event: 'workspace.store',
      errorType: 'Error',
    });
    const serialized = JSON.stringify(spy.mock.calls);
    for (const banned of BANNED) {
      expect(serialized).not.toContain(banned);
    }
  });
});
