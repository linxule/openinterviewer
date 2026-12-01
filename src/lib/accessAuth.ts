// Cloudflare Access assertion verification for researcher and operator routes.
//
// The Worker never trusts the edge alone: every researcher request verifies
// `Cf-Access-Jwt-Assertion` with `jose` against the team's published RS256 keys,
// exact issuer (`https://<team>.cloudflareaccess.com`), exact audience, `exp`,
// and `nbf`. Missing or malformed configuration fails closed (`sign-in-not-configured`).
// An assertion with a valid `email` claim resolves to `Actor { kind: 'person', email }`
// (lowercased); a service token (no `email`, carries `common_name`) is never a person.

import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { noStoreJson } from '@/lib/noStoreJson';
import type { Actor } from '@/lib/people/types';
import { SECRET_PLACEHOLDERS } from './deploymentConfig';
import { currentWorkerInvocation, type WorkerEnv } from './runtime/workerInvocation';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  accessCertsUrl,
  accessIssuer,
  accessLogoutUrl,
  accessTeamDomain,
} from './accessUrls';

export {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  accessCertsUrl,
  accessIssuer,
  accessLogoutUrl,
  accessTeamDomain,
};

const AUD_TAG = /^[A-Za-z0-9]{1,128}$/;
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_ASSERTION_CHARS = 16_384;
const MAX_EMAIL_CHARS = 320;
/** Same address invariant as `cloudflare/workspace/people.ts`: one `@`, dotted domain, no whitespace or control characters. */
const EMAIL_ADDRESS = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

export type AccessSettings = {
  teamDomain: string;
  audience: string;
  issuer: string;
  certsUrl: string;
  logoutUrl: string;
};

export type KeySetLookup = (teamDomain: string) => JWTVerifyGetKey;

export type AccessVerifyOptions = {
  keySetFor?: KeySetLookup;
};

export type PersonActor = Extract<Actor, { kind: 'person' }>;

export type AccessClaimActor =
  | { kind: 'person'; actor: PersonActor }
  | { kind: 'service'; commonName: string }
  | { kind: 'invalid' };

export type AccessResearcherAuthResult =
  | { status: 'authenticated'; actor: PersonActor; teamDomain: string; logoutUrl: string }
  | { status: 'sign-in-not-configured' }
  | { status: 'unauthenticated'; reason: 'missing' | 'invalid' }
  | { status: 'service-token' };

export type AccessServiceAuthResult =
  | { status: 'authenticated'; actor: Extract<Actor, { kind: 'operator' }>; commonName: string }
  | { status: 'sign-in-not-configured' }
  | { status: 'unauthenticated'; reason: 'missing' | 'invalid' }
  | { status: 'person-token' };

function validAudience(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!AUD_TAG.test(trimmed) || SECRET_PLACEHOLDERS.test(trimmed)) return null;
  return trimmed;
}

/**
 * Validated team domain and application audience, or null when either is
 * missing or malformed (callers then fail closed with `sign-in-not-configured`).
 */
export function accessSettings(teamDomain: unknown, audience: unknown): AccessSettings | null {
  const team = accessTeamDomain(teamDomain);
  const aud = validAudience(audience);
  if (!team || !aud || SECRET_PLACEHOLDERS.test(team)) return null;
  return {
    teamDomain: team,
    audience: aud,
    issuer: accessIssuer(team),
    certsUrl: accessCertsUrl(team),
    logoutUrl: `https://${team}/cdn-cgi/access/logout`,
  };
}

const remoteKeySets = new Map<string, JWTVerifyGetKey>();

/** Published RS256 key set for `<team>.cloudflareaccess.com`, cached per isolate. */
export function remoteKeySet(teamDomain: string): JWTVerifyGetKey {
  const valid = accessTeamDomain(teamDomain);
  if (!valid) throw new Error('Invalid Cloudflare Access team domain');
  let keySet = remoteKeySets.get(valid);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(accessCertsUrl(valid)));
    remoteKeySets.set(valid, keySet);
  }
  return keySet;
}

/**
 * Verifies the `Cf-Access-Jwt-Assertion` header on `request` against `settings`
 * and `keySet` (RS256 only, exact issuer, exact audience, `exp` required, `nbf`
 * enforced when present). Underlying `jose` errors never leave this boundary.
 */
export async function verifyAccessAssertion(
  request: Request,
  settings: AccessSettings,
  keySet: JWTVerifyGetKey = remoteKeySet(settings.teamDomain),
): Promise<{ ok: true; claims: JWTPayload } | { ok: false; reason: 'missing' | 'invalid' }> {
  const raw = request.headers.get(ACCESS_ASSERTION_HEADER);
  if (raw === null) return { ok: false, reason: 'missing' };
  if (raw === '' || raw.length > MAX_ASSERTION_CHARS || !COMPACT_JWS.test(raw)) {
    return { ok: false, reason: 'invalid' };
  }
  try {
    const { payload, protectedHeader } = await jwtVerify(raw, keySet, {
      issuer: settings.issuer,
      audience: settings.audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    });
    if (protectedHeader.alg !== 'RS256') return { ok: false, reason: 'invalid' };
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return { ok: false, reason: 'invalid' };
    if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf))) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, claims: payload };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/**
 * Maps verified Access JWT claims to a person or a service token.
 * A valid `email` claim (lowercased) is a person; a token without `email`
 * carrying `common_name` is a service token and is never a person.
 */
export function classifyAccessClaims(claims: JWTPayload): AccessClaimActor {
  const rawEmail = claims.email;
  const rawCommonName = claims.common_name;
  const hasEmail = rawEmail !== undefined && rawEmail !== '';
  const hasCommonName = typeof rawCommonName === 'string' && rawCommonName.trim() !== '';

  if (hasEmail) {
    // Cloudflare Access never puts both an email and a service-token common_name on one assertion.
    if (hasCommonName || typeof rawEmail !== 'string') return { kind: 'invalid' };
    const email = rawEmail.trim().toLowerCase();
    if (email.length > MAX_EMAIL_CHARS || !EMAIL_ADDRESS.test(email)) return { kind: 'invalid' };
    return { kind: 'person', actor: { kind: 'person', email } };
  }

  if (hasCommonName) {
    return { kind: 'service', commonName: (rawCommonName as string).trim() };
  }

  return { kind: 'invalid' };
}

function resolveEnv(explicit?: WorkerEnv | NodeJS.ProcessEnv): Readonly<Record<string, unknown>> {
  if (explicit) return explicit as Readonly<Record<string, unknown>>;
  const invocation = currentWorkerInvocation();
  if (invocation) return invocation.env;
  return process.env as Readonly<Record<string, unknown>>;
}

/**
 * Verifies a researcher request's Cloudflare Access assertion.
 * Fails closed (`sign-in-not-configured`) when `CF_ACCESS_TEAM_DOMAIN` or
 * `CF_ACCESS_AUD` is missing or malformed, and refuses service tokens with
 * `service-token` so a machine credential can never act as a person.
 */
export async function verifyResearcherAccessAssertion(
  request: Request,
  env?: WorkerEnv | NodeJS.ProcessEnv,
  options?: AccessVerifyOptions,
): Promise<AccessResearcherAuthResult> {
  const source = resolveEnv(env);
  const settings = accessSettings(source[ACCESS_TEAM_DOMAIN_ENV], source[ACCESS_AUD_ENV]);
  if (!settings) return { status: 'sign-in-not-configured' };

  const keySet = (options?.keySetFor ?? remoteKeySet)(settings.teamDomain);
  const verified = await verifyAccessAssertion(request, settings, keySet);
  if (!verified.ok) return { status: 'unauthenticated', reason: verified.reason };

  const classified = classifyAccessClaims(verified.claims);
  if (classified.kind === 'person') {
    return {
      status: 'authenticated',
      actor: classified.actor,
      teamDomain: settings.teamDomain,
      logoutUrl: settings.logoutUrl,
    };
  }
  if (classified.kind === 'service') return { status: 'service-token' };
  return { status: 'unauthenticated', reason: 'invalid' };
}

/**
 * Verifies an operator route's Cloudflare Access service-token assertion against
 * `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_OPERATOR_AUD`. Refuses person tokens
 * and refuses if `CF_ACCESS_OPERATOR_AUD` shares the researcher `CF_ACCESS_AUD`.
 */
export async function verifyServiceAccessAssertion(
  request: Request,
  env?: WorkerEnv | NodeJS.ProcessEnv,
  options?: AccessVerifyOptions,
): Promise<AccessServiceAuthResult> {
  const source = resolveEnv(env);
  const settings = accessSettings(source[ACCESS_TEAM_DOMAIN_ENV], source[ACCESS_OPERATOR_AUD_ENV]);
  if (!settings) return { status: 'sign-in-not-configured' };

  const researcherAud = validAudience(source[ACCESS_AUD_ENV]);
  if (researcherAud && researcherAud === settings.audience) {
    return { status: 'sign-in-not-configured' };
  }

  const keySet = (options?.keySetFor ?? remoteKeySet)(settings.teamDomain);
  const verified = await verifyAccessAssertion(request, settings, keySet);
  if (!verified.ok) return { status: 'unauthenticated', reason: verified.reason };

  const classified = classifyAccessClaims(verified.claims);
  if (classified.kind === 'service') {
    return { status: 'authenticated', actor: { kind: 'operator' }, commonName: classified.commonName };
  }
  if (classified.kind === 'person') return { status: 'person-token' };
  return { status: 'unauthenticated', reason: 'invalid' };
}

/**
 * True whenever Cloudflare Access authority governs this runtime: when any
 * `CF_ACCESS_*` variable is present (even if blank or partial, so partial
 * configuration fails closed with 503 rather than falling back to 5.x cookies)
 * or when the legacy 5.x `SESSION_SECRET` is absent.
 */
export function usesAccessAuthority(
  env?: WorkerEnv | NodeJS.ProcessEnv | Readonly<Record<string, unknown>>,
): boolean {
  const source = resolveEnv(env as WorkerEnv | NodeJS.ProcessEnv | undefined);
  if (
    source[ACCESS_TEAM_DOMAIN_ENV] !== undefined
    || source[ACCESS_AUD_ENV] !== undefined
    || source[ACCESS_OPERATOR_AUD_ENV] !== undefined
  ) {
    return true;
  }
  const sessionSecret = source.SESSION_SECRET;
  return typeof sessionSecret !== 'string' || sessionSecret.trim() === '';
}

/** Standard `no-store` JSON HTTP refusal for a failed researcher Access check. */
export function accessAuthFailureResponse(
  result: Exclude<AccessResearcherAuthResult, { status: 'authenticated' }>,
) {
  switch (result.status) {
    case 'sign-in-not-configured':
      return noStoreJson(
        { error: 'Sign-in is not configured.', code: 'SIGN_IN_NOT_CONFIGURED', retryable: false },
        503,
      );
    case 'service-token':
      return noStoreJson(
        { error: 'A service token is never a person.', code: 'SERVICE_TOKEN_FORBIDDEN' },
        403,
      );
    case 'unauthenticated':
      return noStoreJson(
        { error: 'Sign-in required.', code: 'SIGN_IN_REQUIRED' },
        401,
      );
  }
}
