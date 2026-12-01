// @vitest-environment node
//
// Operator authority matrix: OPERATOR_TOKEN from the Worker invocation env
// compared in constant time over SHA-256 digests, paired with a verified RS256
// Cloudflare Access service token for CF_ACCESS_OPERATOR_AUD.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

import { timingSafeEqual } from 'node:crypto';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
} from '@/lib/accessAuth';
import { createDevAccessJwks, type DevAccessJwks } from '@/lib/accessDevJwks';
import {
  operatorAuthorityRefusal,
  operatorTokensMatch,
  type OperatorRequestLabel,
} from '@/lib/operatorAuth';
import {
  clearInvocation,
  installInvocation as installWorkerInvocation,
  stubEnv,
} from '../fixtures/workerRuntime';

const TOKEN = 'synthetic-operator-token-0123456789abcdefg';
const TEAM = 'ops-matrix.cloudflareaccess.com';
const APP_AUD = '1'.repeat(64);
const OPERATOR_AUD = '2'.repeat(64);
const LABEL: OperatorRequestLabel = { route: '/api/operator/status', method: 'GET', operation: 'status' };

let jwks: DevAccessJwks;
let serviceAssertion: string;
let logLines: string[] = [];

beforeAll(async () => {
  jwks = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: APP_AUD,
    operatorAudience: OPERATOR_AUD,
    kid: 'ops-matrix-1',
  });
  serviceAssertion = await jwks.mintServiceAssertion('installer.access');
});

function installInvocation(env: Record<string, unknown>): void {
  installWorkerInvocation(
    {
      [ACCESS_TEAM_DOMAIN_ENV]: TEAM,
      [ACCESS_AUD_ENV]: APP_AUD,
      [ACCESS_OPERATOR_AUD_ENV]: OPERATOR_AUD,
      ...env,
    },
    { kind: 'address', address: '203.0.113.7' },
  );
}

function request(authorization?: string, assertion: string | null = serviceAssertion): Request {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  if (assertion !== null) headers[ACCESS_ASSERTION_HEADER] = assertion;
  return new Request('https://openinterviewer.example.workers.dev/api/operator/status', { headers });
}

function operatorEvents(): Array<Record<string, unknown>> {
  return logLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.event === 'operator.action');
}

beforeEach(() => {
  stubEnv({ OPERATOR_TOKEN: undefined, NODE_ENV: undefined });
  installInvocation({ OPERATOR_TOKEN: TOKEN });
  logLines = [];
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    logLines.push(String(line));
  });
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  const joined = logLines.join('\n');
  expect(joined).not.toContain(TOKEN);
  expect(joined).not.toContain(serviceAssertion);
});

async function refusal(authorization?: string, assertion: string | null = serviceAssertion) {
  const response = await operatorAuthorityRefusal(request(authorization, assertion), LABEL, {
    keySetFor: () => jwks.keySet,
  });
  if (!response) return null;
  return { status: response.status, body: await response.json(), headers: response.headers };
}

describe('operator authority', () => {
  it('accepts the configured bearer token with a valid Access service token', async () => {
    expect(await refusal(`Bearer ${TOKEN}`)).toBeNull();
  });

  it.each([
    ['unset', undefined],
    ['shorter than 32 characters', 'short-operator-token-0123456789'],
    ['a template placeholder', 'change-me-operator-token-0123456789abcdef'],
    ['padded with whitespace', ` ${TOKEN}`],
  ])('never opens when OPERATOR_TOKEN is %s (503 not configured)', async (_label, configured) => {
    installInvocation(configured === undefined ? {} : { OPERATOR_TOKEN: configured });
    const result = await refusal(`Bearer ${configured ?? TOKEN}`);
    expect(result?.status).toBe(503);
    expect(result?.body).toMatchObject({ code: 'OPERATOR_NOT_CONFIGURED', retryable: false });
  });

  it('reads OPERATOR_TOKEN from the Worker invocation env, never from process.env', async () => {
    installInvocation({});
    process.env.OPERATOR_TOKEN = TOKEN;
    expect((await refusal(`Bearer ${TOKEN}`))?.status).toBe(503);
  });

  it.each([
    ['missing', undefined],
    ['wrong with equal length', `Bearer ${TOKEN.slice(0, -1)}h`],
    ['wrong and shorter', 'Bearer synthetic-operator'],
    ['the token without the Bearer scheme', TOKEN],
    ['a Basic credential', `Basic ${Buffer.from(`operator:${TOKEN}`).toString('base64')}`],
    ['the token with trailing text', `Bearer ${TOKEN} extra`],
  ])('refuses an Authorization header that is %s (401)', async (_label, authorization) => {
    const result = await refusal(authorization);
    expect(result?.status).toBe(401);
    expect(result?.body).toEqual({ error: 'Operator authorization required.', code: 'OPERATOR_UNAUTHORIZED' });
    expect(result?.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('compares tokens in constant time over equal-length digests, whatever length is presented', async () => {
    const compare = vi.mocked(timingSafeEqual);
    compare.mockClear();
    expect(operatorTokensMatch('x', TOKEN)).toBe(false);
    expect(operatorTokensMatch(TOKEN, TOKEN)).toBe(true);
    expect(compare).toHaveBeenCalledTimes(2);
    for (const [left, right] of compare.mock.calls) {
      expect((left as Buffer).byteLength).toBe(32);
      expect((right as Buffer).byteLength).toBe(32);
    }

    compare.mockClear();
    await refusal('Bearer short');
    await refusal(undefined);
    expect(compare).toHaveBeenCalledTimes(2);
  });

  it('refuses a correct bearer token without a valid Access service token (401)', async () => {
    const none = await refusal(`Bearer ${TOKEN}`, null);
    expect(none?.status).toBe(401);
    expect(none?.body.code).toBe('SIGN_IN_REQUIRED');

    const forged = await refusal(`Bearer ${TOKEN}`, 'forged.service.token');
    expect(forged?.status).toBe(401);
    expect(forged?.body.code).toBe('SIGN_IN_REQUIRED');
  });

  it('logs each refusal decision as one allowlisted operator.action event without content', async () => {
    await refusal(undefined);
    await refusal(`Bearer ${TOKEN}`);
    const events = operatorEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'operator.action',
      route: '/api/operator/status',
      method: 'GET',
      operation: 'status',
      status: 401,
      reason: 'invalid',
    });
    expect(Object.keys(events[0]).sort()).toEqual(['event', 'method', 'operation', 'reason', 'route', 'status', 'ts']);
  });
});
