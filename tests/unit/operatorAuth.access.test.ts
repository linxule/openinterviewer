// @vitest-environment node

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
} from '@/lib/accessAuth';
import { createDevAccessJwks, type DevAccessJwks } from '@/lib/accessDevJwks';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import {
  operatorAuthorityRefusal,
  verifyOperatorAccessAssertion,
  type OperatorRequestLabel,
} from '@/lib/operatorAuth';
import { clearInvocation, cookieJar, installInvocation, stubEnv } from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

const TOKEN = 'synthetic-operator-token-0123456789abcdefg';
const TEAM = 'ops-team.cloudflareaccess.com';
const APP_AUD = '1'.repeat(64);
const OPERATOR_AUD = '2'.repeat(64);
const LABEL: OperatorRequestLabel = { route: '/api/operator/status', method: 'GET', operation: 'status' };

let jwks: DevAccessJwks;
let attacker: DevAccessJwks;

beforeAll(async () => {
  jwks = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: APP_AUD,
    operatorAudience: OPERATOR_AUD,
    kid: 'ops-key-1',
  });
  attacker = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: APP_AUD,
    operatorAudience: OPERATOR_AUD,
    kid: 'ops-key-1',
  });
});

beforeEach(() => {
  cookieJar.clear();
  stubEnv({
    SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
    PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
    NODE_ENV: undefined,
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function withEnv(overrides: Record<string, unknown> = {}): void {
  installInvocation(
    {
      OPERATOR_TOKEN: TOKEN,
      [ACCESS_TEAM_DOMAIN_ENV]: TEAM,
      [ACCESS_AUD_ENV]: APP_AUD,
      [ACCESS_OPERATOR_AUD_ENV]: OPERATOR_AUD,
      ...overrides,
    },
    { kind: 'address', address: '203.0.113.9' },
  );
}

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://study.example.edu/api/operator/status', { headers });
}

describe('verifyOperatorAccessAssertion (6.0 service token + OPERATOR_TOKEN)', () => {
  it('accepts only when both OPERATOR_TOKEN and a valid operator-AUD service token are present', async () => {
    withEnv();
    const assertion = await jwks.mintServiceAssertion('installer-operator.access');
    const refusal = await verifyOperatorAccessAssertion(
      makeRequest({
        authorization: `Bearer ${TOKEN}`,
        [ACCESS_ASSERTION_HEADER]: assertion,
      }),
      LABEL,
      { keySetFor: () => jwks.keySet },
    );
    expect(refusal).toBeNull();
  });

  it('refuses a person assertion (carries email) on /api/operator/* with 403', async () => {
    withEnv();
    const personForOperatorAud = await jwks.mintEmailAssertion('owner@uni.edu', { aud: OPERATOR_AUD });
    const refusal = await verifyOperatorAccessAssertion(
      makeRequest({
        authorization: `Bearer ${TOKEN}`,
        [ACCESS_ASSERTION_HEADER]: personForOperatorAud,
      }),
      LABEL,
      { keySetFor: () => jwks.keySet },
    );
    expect(refusal?.status).toBe(403);
    expect(await refusal?.json()).toMatchObject({ code: 'SERVICE_TOKEN_REQUIRED' });
  });

  it('refuses service tokens for the main researcher AUD, forged tokens, missing assertions, and client headers alone', async () => {
    withEnv();
    const mainAppServiceToken = await jwks.mintServiceAssertion('installer.access', { aud: APP_AUD });
    const forgedServiceToken = await attacker.mintServiceAssertion('installer.access');

    const cases: Array<Record<string, string>> = [
      { authorization: `Bearer ${TOKEN}` },
      { authorization: `Bearer ${TOKEN}`, [ACCESS_ASSERTION_HEADER]: mainAppServiceToken },
      { authorization: `Bearer ${TOKEN}`, [ACCESS_ASSERTION_HEADER]: forgedServiceToken },
      { authorization: `Bearer ${TOKEN}`, 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' },
    ];
    for (const headers of cases) {
      const refusal = await verifyOperatorAccessAssertion(makeRequest(headers), LABEL, {
        keySetFor: () => jwks.keySet,
      });
      expect(refusal?.status).toBe(401);
    }
  });

  it('fails closed (503) when Access operator config is missing, malformed, or shares researcher AUD or OPERATOR_TOKEN', async () => {
    const assertion = await jwks.mintServiceAssertion();
    for (const overrides of [
      { [ACCESS_OPERATOR_AUD_ENV]: '' },
      { [ACCESS_TEAM_DOMAIN_ENV]: '' },
      { [ACCESS_OPERATOR_AUD_ENV]: APP_AUD },
      { OPERATOR_TOKEN: 'a'.repeat(64), [ACCESS_OPERATOR_AUD_ENV]: 'a'.repeat(64) },
    ]) {
      withEnv(overrides);
      const token = (overrides as { OPERATOR_TOKEN?: string }).OPERATOR_TOKEN ?? TOKEN;
      const refusal = await verifyOperatorAccessAssertion(
        makeRequest({
          authorization: `Bearer ${token}`,
          [ACCESS_ASSERTION_HEADER]: assertion,
        }),
        LABEL,
        { keySetFor: () => jwks.keySet },
      );
      expect(refusal?.status).toBe(503);
    }
  });

  it('never falls back to researcher session cookies when Access vars are bound or SESSION_SECRET is absent', async () => {
    cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());

    // Partial CF_ACCESS_TEAM_DOMAIN or researcher-only CF_ACCESS_AUD alongside SESSION_SECRET -> fails closed (503).
    for (const partialEnv of [
      { [ACCESS_TEAM_DOMAIN_ENV]: '' },
      { [ACCESS_AUD_ENV]: APP_AUD },
    ]) {
      installInvocation(
        {
          OPERATOR_TOKEN: TOKEN,
          SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
          ...partialEnv,
        },
        { kind: 'address', address: '203.0.113.9' },
      );
      const partial = await operatorAuthorityRefusal(makeRequest({ authorization: `Bearer ${TOKEN}` }), LABEL, {
        keySetFor: () => jwks.keySet,
      });
      expect(partial?.status).toBe(503);
    }

    // No SESSION_SECRET in Worker env -> Access path runs and fails closed (503).
    installInvocation({ OPERATOR_TOKEN: TOKEN }, { kind: 'address', address: '203.0.113.9' });
    const withoutSessionSecret = await operatorAuthorityRefusal(
      makeRequest({ authorization: `Bearer ${TOKEN}` }),
      LABEL,
      { keySetFor: () => jwks.keySet },
    );
    expect(withoutSessionSecret?.status).toBe(503);
  });
});
