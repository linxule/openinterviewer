// Researcher actor resolution seam for Export v2 routes (/api/export/**).
// Verifies the Cloudflare Access RS256 assertion against the installation's
// team domain and audience, with a loopback-only development persona header
// for `next dev`. `@integrator` can swap callers directly to `@/lib/researcherActor`
// once `@spine` and `@access-people` merge.

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Actor } from '@/lib/people/types';
import type { WorkerEnv } from '@/lib/runtime/workerInvocation';

export const ACCESS_ASSERTION_HEADER = 'Cf-Access-Jwt-Assertion';
export const DEV_ACTOR_HEADER = 'x-openinterviewer-dev-actor';

const TEAM_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const ACCESS_SUFFIX = '.cloudflareaccess.com';
const AUD_TAG = /^[A-Za-z0-9]{1,128}$/;
const EMAIL = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

function normalizeAccessTeamDomain(raw: string): string | null {
  const lowered = raw.trim().toLowerCase();
  if (!lowered) return null;
  const label = lowered.endsWith(ACCESS_SUFFIX)
    ? lowered.slice(0, -ACCESS_SUFFIX.length)
    : lowered;
  return TEAM_LABEL.test(label) ? `${label}${ACCESS_SUFFIX}` : null;
}

export type ExportActorOutcome =
  | { ok: true; actor: Extract<Actor, { kind: 'person' }> }
  | { ok: false; reason: 'sign-in-not-configured' | 'unauthenticated' | 'service-token' };

const remoteKeySets = new Map<string, JWTVerifyGetKey>();
let testKeySetOverride: JWTVerifyGetKey | null = null;

/** Test-only JWK set injection so unit route tests verify real RS256 signatures offline. */
export function setExportTestKeySet(keySet: JWTVerifyGetKey | null): void {
  testKeySetOverride = keySet;
}

function keySetFor(teamDomain: string): JWTVerifyGetKey {
  if (testKeySetOverride) return testKeySetOverride;
  let cached = remoteKeySets.get(teamDomain);
  if (!cached) {
    cached = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    remoteKeySets.set(teamDomain, cached);
  }
  return cached;
}

function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}

function envString(env: WorkerEnv | undefined, name: string): string {
  const fromWorker = env?.[name];
  if (typeof fromWorker === 'string' && fromWorker.trim().length > 0) return fromWorker.trim();
  const fromProcess = process.env[name];
  return typeof fromProcess === 'string' ? fromProcess.trim() : '';
}

export async function resolveExportActor(request: Request, env?: WorkerEnv): Promise<ExportActorOutcome> {
  if (!env && process.env.NODE_ENV === 'development' && isLoopbackUrl(request.url) && !request.headers.get(ACCESS_ASSERTION_HEADER)) {
    const rawDevEmail = (request.headers.get(DEV_ACTOR_HEADER) ?? 'owner@example.edu')
      .trim()
      .toLowerCase();
    if (rawDevEmail.length <= 320 && EMAIL.test(rawDevEmail)) {
      return { ok: true, actor: { kind: 'person', email: rawDevEmail } };
    }
  }

  const teamDomain = normalizeAccessTeamDomain(envString(env, 'CF_ACCESS_TEAM_DOMAIN'));
  const audience = envString(env, 'CF_ACCESS_AUD');
  if (!teamDomain || !AUD_TAG.test(audience)) {
    return { ok: false, reason: 'sign-in-not-configured' };
  }

  const assertion = request.headers.get(ACCESS_ASSERTION_HEADER);
  if (!assertion) {
    return { ok: false, reason: 'unauthenticated' };
  }

  try {
    const { payload } = await jwtVerify(assertion, keySetFor(teamDomain), {
      issuer: `https://${teamDomain}`,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp'],
    });
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (email.length > 0 && email.length <= 320 && EMAIL.test(email)) {
      return { ok: true, actor: { kind: 'person', email } };
    }
    if (typeof payload.common_name === 'string' && payload.common_name.length > 0) {
      return { ok: false, reason: 'service-token' };
    }
    return { ok: false, reason: 'unauthenticated' };
  } catch {
    return { ok: false, reason: 'unauthenticated' };
  }
}
