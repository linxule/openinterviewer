// @vitest-environment node

import { NextRequest } from 'next/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  accessAuthFailureResponse,
  accessLogoutUrl,
  accessSettings,
  verifyResearcherAccessAssertion,
} from '@/lib/accessAuth';
import {
  DEV_PERSONA_EMAILS,
  DEV_PERSONA_HEADER,
  createDevAccessJwks,
  isDevJwksForbidden,
  verifyLoopbackDevResearcherAssertion,
  type DevAccessJwks,
} from '@/lib/accessDevJwks';
import { proxy } from '@/proxy';
import { clearInvocation, installInvocation } from '../fixtures/workerRuntime';

const TEAM = 'research-team.cloudflareaccess.com';
const AUD = 'a'.repeat(64);
const OPERATOR_AUD = 'b'.repeat(64);
const ENV = {
  [ACCESS_TEAM_DOMAIN_ENV]: TEAM,
  [ACCESS_AUD_ENV]: AUD,
};

let issuer: DevAccessJwks;
let attacker: DevAccessJwks;

beforeAll(async () => {
  issuer = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: AUD,
    operatorAudience: OPERATOR_AUD,
    kid: 'team-key-1',
  });
  // Same kid, independent RSA keypair: models a forged assertion.
  attacker = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: AUD,
    operatorAudience: OPERATOR_AUD,
    kid: 'team-key-1',
  });
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

function unsignedJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.`;
}

function requestWith(token?: string, url = 'https://study.example.edu/api/rpc'): Request {
  return new Request(url, {
    headers: token === undefined ? {} : { [ACCESS_ASSERTION_HEADER]: token },
  });
}

describe('Cloudflare Access researcher assertion verification', () => {
  it('verifies a valid RS256 assertion, lowercases the email into a person Actor, and builds the logout URL', async () => {
    const seenDomains: string[] = [];
    const token = await issuer.mintEmailAssertion('  Dana.Researcher@Uni.EDU ');
    const result = await verifyResearcherAccessAssertion(requestWith(token), ENV, {
      keySetFor: (domain) => {
        seenDomains.push(domain);
        return issuer.keySet;
      },
    });

    expect(seenDomains).toEqual([TEAM]);
    expect(result).toEqual({
      status: 'authenticated',
      actor: { kind: 'person', email: 'dana.researcher@uni.edu' },
      teamDomain: TEAM,
      logoutUrl: `https://${TEAM}/cdn-cgi/access/logout`,
    });
    expect(accessLogoutUrl(TEAM)).toBe(`https://${TEAM}/cdn-cgi/access/logout`);
    expect(accessLogoutUrl('https://evil.example.com')).toBeNull();
  });

  it('refuses missing assertions, wrong aud, wrong iss, expired, future nbf, forged keys, and invalid email claims', async () => {
    const now = Math.floor(Date.now() / 1000);
    const missing = await verifyResearcherAccessAssertion(requestWith(), ENV, {
      keySetFor: () => issuer.keySet,
    });
    expect(missing).toEqual({ status: 'unauthenticated', reason: 'missing' });
    if (missing.status === 'authenticated') throw new Error('expected unauthenticated');
    expect(accessAuthFailureResponse(missing).status).toBe(401);

    const invalidCases: Array<[string, () => Promise<string>]> = [
      ['empty header', async () => ''],
      ['forged signature (same kid, wrong RSA key)', () => attacker.mintEmailAssertion('dana@uni.edu')],
      ['expired assertion', () => issuer.mintEmailAssertion('dana@uni.edu', { exp: now - 30 })],
      ['missing exp claim', () => issuer.mintEmailAssertion('dana@uni.edu', { exp: null })],
      ['not yet valid (future nbf)', () => issuer.mintEmailAssertion('dana@uni.edu', { nbf: now + 300 })],
      ['wrong audience', () => issuer.mintEmailAssertion('dana@uni.edu', { aud: 'c'.repeat(64) })],
      ['operator audience on researcher route', () => issuer.mintEmailAssertion('dana@uni.edu', { aud: OPERATOR_AUD })],
      ['missing audience', () => issuer.mintEmailAssertion('dana@uni.edu', { aud: null })],
      ['wrong issuer team', () => issuer.mintEmailAssertion('dana@uni.edu', { iss: 'https://other-team.cloudflareaccess.com' })],
      ['issuer without https://', () => issuer.mintEmailAssertion('dana@uni.edu', { iss: TEAM })],
      ['non-email claim', () => issuer.mintAssertion({ claims: { email: 'dana-not-an-email' } })],
      ['neither email nor common_name', () => issuer.mintAssertion({ claims: { sub: 'abc' } })],
      ['hybrid email + service common_name', () => issuer.mintAssertion({ claims: { email: 'dana@uni.edu', common_name: 'svc.access' } })],
      ['alg none', async () => unsignedJwt({ email: 'dana@uni.edu', aud: AUD, iss: `https://${TEAM}`, exp: now + 600 })],
      [
        'HS256 signed with AUD as symmetric secret',
        () =>
          new SignJWT({ email: 'dana@uni.edu' })
            .setProtectedHeader({ alg: 'HS256', kid: issuer.kid })
            .setAudience(AUD)
            .setIssuer(`https://${TEAM}`)
            .setExpirationTime(now + 600)
            .sign(new TextEncoder().encode(AUD)),
      ],
      ['malformed compact token', async () => 'not.a.jwt'],
    ];

    for (const [label, makeToken] of invalidCases) {
      const token = await makeToken();
      const result = await verifyResearcherAccessAssertion(requestWith(token), ENV, {
        keySetFor: () => issuer.keySet,
      });
      expect(result, label).toEqual({ status: 'unauthenticated', reason: 'invalid' });
    }
  });

  it('refuses algorithm confusion (PS256) even when the published JWK omits alg', async () => {
    const { privateKey, publicKey } = await generateKeyPair('PS256', { extractable: true });
    const looseJwk = { ...(await exportJWK(publicKey)), kid: 'loose-key' };
    delete looseJwk.alg;
    const looseKeySet = createLocalJWKSet({ keys: [looseJwk] });
    const token = await new SignJWT({ email: 'dana@uni.edu' })
      .setProtectedHeader({ alg: 'PS256', kid: 'loose-key' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    const result = await verifyResearcherAccessAssertion(requestWith(token), ENV, {
      keySetFor: () => looseKeySet,
    });
    expect(result).toEqual({ status: 'unauthenticated', reason: 'invalid' });
  });

  it('never treats a service token (no email) as a person on researcher routes', async () => {
    const serviceTokenForResearcherAud = await issuer.mintServiceAssertion('cli-client.access', { aud: AUD });
    const result = await verifyResearcherAccessAssertion(requestWith(serviceTokenForResearcherAud), ENV, {
      keySetFor: () => issuer.keySet,
    });
    expect(result).toEqual({ status: 'service-token' });
    if (result.status === 'authenticated') throw new Error('expected service-token');
    const response = accessAuthFailureResponse(result);
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('fails closed (sign-in-not-configured) when team domain or audience is missing or malformed', async () => {
    const validToken = await issuer.mintEmailAssertion('dana@uni.edu');
    const badConfigs: Array<[string, Record<string, string | undefined>]> = [
      ['empty env', {}],
      ['missing team domain', { [ACCESS_AUD_ENV]: AUD }],
      ['missing audience', { [ACCESS_TEAM_DOMAIN_ENV]: TEAM }],
      ['team domain with scheme', { [ACCESS_TEAM_DOMAIN_ENV]: `https://${TEAM}`, [ACCESS_AUD_ENV]: AUD }],
      ['team domain with path', { [ACCESS_TEAM_DOMAIN_ENV]: `${TEAM}/certs`, [ACCESS_AUD_ENV]: AUD }],
      ['non-cloudflareaccess host', { [ACCESS_TEAM_DOMAIN_ENV]: 'attacker.example.com', [ACCESS_AUD_ENV]: AUD }],
      ['multi-subdomain before cloudflareaccess.com', { [ACCESS_TEAM_DOMAIN_ENV]: 'a.b.cloudflareaccess.com', [ACCESS_AUD_ENV]: AUD }],
      ['whitespace audience', { [ACCESS_TEAM_DOMAIN_ENV]: TEAM, [ACCESS_AUD_ENV]: '   ' }],
      ['placeholder audience', { [ACCESS_TEAM_DOMAIN_ENV]: TEAM, [ACCESS_AUD_ENV]: 'replace_me' }],
    ];

    for (const [label, badEnv] of badConfigs) {
      expect(accessSettings(badEnv[ACCESS_TEAM_DOMAIN_ENV], badEnv[ACCESS_AUD_ENV]), label).toBeNull();
      const result = await verifyResearcherAccessAssertion(requestWith(validToken), badEnv, {
        keySetFor: () => issuer.keySet,
      });
      expect(result, label).toEqual({ status: 'sign-in-not-configured' });
      if (result.status === 'authenticated') throw new Error('expected sign-in-not-configured');
      expect(accessAuthFailureResponse(result).status).toBe(503);
    }
  });
});

describe('accessDevJwks safety boundary and loopback persona verification', () => {
  it('signs real RS256 assertions for configurable dev personas verified through jose', async () => {
    const dev = await createDevAccessJwks();
    for (const persona of ['owner', 'editor', 'reader', 'stranger'] as const) {
      const token = await dev.mintPersonaAssertion(persona);
      const verified = await verifyResearcherAccessAssertion(requestWith(token), dev.env, {
        keySetFor: () => dev.keySet,
      });
      expect(verified).toEqual({
        status: 'authenticated',
        actor: { kind: 'person', email: DEV_PERSONA_EMAILS[persona] },
        teamDomain: dev.teamDomain,
        logoutUrl: `https://${dev.teamDomain}/cdn-cgi/access/logout`,
      });
    }
  });

  it('is strictly unreachable under NODE_ENV=production, inside Worker invocations, or on non-loopback hosts', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(isDevJwksForbidden()).toBe(true);
    await expect(createDevAccessJwks()).rejects.toThrow(/forbidden/);
    expect(await verifyLoopbackDevResearcherAssertion(new Request('http://localhost:3290/api/rpc'))).toBeNull();

    vi.stubEnv('NODE_ENV', 'development');
    // Non-loopback host is refused even in development.
    expect(await verifyLoopbackDevResearcherAssertion(new Request('https://study.example.edu/api/rpc'))).toBeNull();
    // Cloudflare edge headers are refused even on localhost.
    expect(
      await verifyLoopbackDevResearcherAssertion(
        new Request('http://localhost:3290/api/rpc', { headers: { 'cf-connecting-ip': '203.0.113.5' } }),
      ),
    ).toBeNull();
    // Any active Worker invocation is refused even in development on localhost.
    installInvocation({}, { kind: 'address', address: '127.0.0.1' });
    expect(await verifyLoopbackDevResearcherAssertion(new Request('http://localhost:3290/api/rpc'))).toBeNull();
    clearInvocation();

    // Pure loopback `next dev` mints and verifies the requested persona via RS256 jose.
    const devReader = await verifyLoopbackDevResearcherAssertion(
      new Request('http://127.0.0.1:3290/api/rpc', { headers: { [DEV_PERSONA_HEADER]: 'reader' } }),
    );
    expect(devReader).toMatchObject({
      status: 'authenticated',
      actor: { kind: 'person', email: DEV_PERSONA_EMAILS.reader },
    });
  });
});

describe('proxy Access page protection', () => {
  it('enforces Access JWT on /studies, /projects, and /installation while leaving /p/* untouched', async () => {
    installInvocation(ENV, { kind: 'address', address: '203.0.113.8' });
    const personToken = await issuer.mintEmailAssertion('ana@uni.edu');
    const serviceToken = await issuer.mintServiceAssertion('cli.access', { aud: AUD });

    for (const path of ['/studies', '/projects/teachers-and-ai', '/installation']) {
      const noToken = await proxy(new NextRequest(`https://study.example.edu${path}`), {
        keySetFor: () => issuer.keySet,
      });
      expect(noToken.status, `missing token on ${path}`).toBe(401);

      const withServiceToken = await proxy(
        new NextRequest(`https://study.example.edu${path}`, {
          headers: { [ACCESS_ASSERTION_HEADER]: serviceToken },
        }),
        { keySetFor: () => issuer.keySet },
      );
      expect(withServiceToken.status, `service token on ${path}`).toBe(403);

      const withPerson = await proxy(
        new NextRequest(`https://study.example.edu${path}`, {
          headers: { [ACCESS_ASSERTION_HEADER]: personToken },
        }),
        { keySetFor: () => issuer.keySet },
      );
      expect(withPerson.status, `person token on ${path}`).toBe(200);
    }

    // Participant routes pass straight through even with missing Access configuration.
    installInvocation({}, { kind: 'address', address: '203.0.113.8' });
    for (const participantPath of ['/p', '/p/abc123', '/demo']) {
      const res = await proxy(new NextRequest(`https://study.example.edu${participantPath}`));
      expect(res.status, participantPath).toBe(200);
    }

    // Researcher routes fail closed (503) when Access configuration is missing or partial (e.g. only CF_ACCESS_OPERATOR_AUD + SESSION_SECRET).
    const unconfigured = await proxy(new NextRequest('https://study.example.edu/projects/p1'));
    expect(unconfigured.status).toBe(503);

    installInvocation(
      {
        SESSION_SECRET: 'synthetic-session-secret-0123456789abcdefgh',
        CF_ACCESS_OPERATOR_AUD: OPERATOR_AUD,
      },
      { kind: 'address', address: '203.0.113.8' },
    );
    const partialOperatorOnly = await proxy(new NextRequest('https://study.example.edu/projects/p1'));
    expect(partialOperatorOnly.status).toBe(503);
  });
});

