// Resolves the verified person behind a researcher request.
//
// Production and Worker invocations pass through `defaultAccessVerifier`,
// failing closed when sign-in is unconfigured or unauthenticated. Under
// `next dev` outside any Worker invocation, loopback requests without an
// Access assertion resolve a local development actor so researcher screens
// run locally.

import { isLocalHostname } from './appBaseUrl';
import type { Actor } from './people/types';
import { currentWorkerInvocation, type WorkerEnv } from './runtime/workerInvocation';

export type PersonActor = Extract<Actor, { kind: 'person' }>;

export type ResearcherActorOutcome =
  | { status: 'person'; actor: PersonActor }
  | { status: 'service-token' }
  | { status: 'unauthenticated' }
  | { status: 'sign-in-not-configured' };

export type ResearcherActorVerifier = (
  request: Request,
  env: WorkerEnv,
) => Promise<ResearcherActorOutcome> | ResearcherActorOutcome;

/** Non-global symbol so only in-process test harnesses can attach a scripted verifier to `env`. */
export const RESEARCHER_ACTOR_VERIFIER = Symbol('openinterviewer.researcher-actor-verifier');

const MAX_EMAIL_CHARS = 320;
const ADDRESS = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;
const DEFAULT_DEV_EMAIL = 'dev@localhost.test';

/** Normalized person actor for a valid email address, or null. */
export function personActor(value: unknown): PersonActor | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL_CHARS && ADDRESS.test(email) ? { kind: 'person', email } : null;
}

function hostIsLoopback(hostHeader: string | null): boolean {
  if (hostHeader === null) return true;
  const trimmed = hostHeader.trim();
  if (!trimmed) return false;
  try {
    return isLocalHostname(new URL(`http://${trimmed}`).hostname);
  } catch {
    return false;
  }
}

function isLoopbackDevRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== 'development') return false;
  if (currentWorkerInvocation() !== null) return false;
  try {
    const url = new URL(request.url);
    return isLocalHostname(url.hostname) && hostIsLoopback(request.headers.get('host'));
  } catch {
    return false;
  }
}

function normalizeOutcome(outcome: ResearcherActorOutcome): ResearcherActorOutcome {
  if (outcome.status !== 'person') return outcome;
  const actor = personActor(outcome.actor?.email);
  return actor ? { status: 'person', actor } : { status: 'unauthenticated' };
}

/**
 * Verified Access assertion seam. Fails closed (`sign-in-not-configured` when
 * Access settings are absent, `unauthenticated` until an assertion verifier is
 * wired) for every request outside the loopback development path.
 */
const defaultAccessVerifier: ResearcherActorVerifier = (_request, env) => {
  const team = typeof env.CF_ACCESS_TEAM_DOMAIN === 'string' && env.CF_ACCESS_TEAM_DOMAIN.trim() !== '';
  const aud = typeof env.CF_ACCESS_AUD === 'string' && env.CF_ACCESS_AUD.trim() !== '';
  return team && aud ? { status: 'unauthenticated' } : { status: 'sign-in-not-configured' };
};

export async function resolveResearcherActor(
  request: Request,
  env: WorkerEnv = currentWorkerInvocation()?.env ?? {},
  verifier?: ResearcherActorVerifier,
): Promise<ResearcherActorOutcome> {
  const injected = verifier ?? ((env as Record<symbol, unknown>)[RESEARCHER_ACTOR_VERIFIER] as ResearcherActorVerifier | undefined);
  if (injected) return normalizeOutcome(await injected(request, env));

  if (!request.headers.get('cf-access-jwt-assertion') && isLoopbackDevRequest(request)) {
    const envEmail = typeof env.OPENINTERVIEWER_DEV_ACTOR_EMAIL === 'string'
      ? env.OPENINTERVIEWER_DEV_ACTOR_EMAIL
      : process.env.OPENINTERVIEWER_DEV_ACTOR_EMAIL;
    const raw = request.headers.get('x-openinterviewer-dev-actor') ?? envEmail ?? DEFAULT_DEV_EMAIL;
    if (raw.trim() === 'signed-out') return { status: 'unauthenticated' };
    const actor = personActor(raw);
    return actor ? { status: 'person', actor } : { status: 'unauthenticated' };
  }

  return normalizeOutcome(await defaultAccessVerifier(request, env));
}
