// Resolves the verified person behind a researcher request.
//
// Production and Worker invocations verify `Cf-Access-Jwt-Assertion` with `jose`
// through `verifyResearcherAccessAssertion`, failing closed when sign-in is
// unconfigured or unauthenticated and refusing service tokens. Under `next dev`
// outside any Worker invocation, loopback requests without an Access assertion
// mint and verify an ephemeral RS256 development assertion through the same
// verification path so researcher screens run locally.

import {
  ACCESS_ASSERTION_HEADER,
  verifyResearcherAccessAssertion,
  type AccessResearcherAuthResult,
  type AccessVerifyOptions,
} from './accessAuth';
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
  if (request.headers.has('cf-connecting-ip') || request.headers.has('cf-worker')) return false;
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

function fromAccessResult(result: AccessResearcherAuthResult): ResearcherActorOutcome {
  if (result.status === 'authenticated') return normalizeOutcome({ status: 'person', actor: result.actor });
  if (result.status === 'service-token') return { status: 'service-token' };
  if (result.status === 'sign-in-not-configured') return { status: 'sign-in-not-configured' };
  return { status: 'unauthenticated' };
}

export async function resolveResearcherActor(
  request: Request,
  env: WorkerEnv = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv),
  verifier?: ResearcherActorVerifier,
  options?: AccessVerifyOptions,
): Promise<ResearcherActorOutcome> {
  const injected = verifier ?? ((env as Record<symbol, unknown>)[RESEARCHER_ACTOR_VERIFIER] as ResearcherActorVerifier | undefined);
  if (injected) return normalizeOutcome(await injected(request, env));

  if (
    process.env.NODE_ENV === 'development'
    && !request.headers.has(ACCESS_ASSERTION_HEADER)
    && isLoopbackDevRequest(request)
  ) {
    const envEmail = typeof env.OPENINTERVIEWER_DEV_ACTOR_EMAIL === 'string'
      ? env.OPENINTERVIEWER_DEV_ACTOR_EMAIL
      : process.env.OPENINTERVIEWER_DEV_ACTOR_EMAIL;
    const explicitDevActor = request.headers.get('x-openinterviewer-dev-actor') ?? envEmail;
    if (explicitDevActor !== undefined && explicitDevActor !== null) {
      if (explicitDevActor.trim() === 'signed-out') return { status: 'unauthenticated' };
      const actor = personActor(explicitDevActor);
      if (!actor) return { status: 'unauthenticated' };
      const { verifyLoopbackDevResearcherAssertion } = await import('./accessDevJwks');
      const dev = await verifyLoopbackDevResearcherAssertion(request, { email: actor.email });
      return dev ? fromAccessResult(dev) : { status: 'unauthenticated' };
    }
    const { verifyLoopbackDevResearcherAssertion } = await import('./accessDevJwks');
    const dev = await verifyLoopbackDevResearcherAssertion(request);
    if (dev) return fromAccessResult(dev);
  }

  return fromAccessResult(await verifyResearcherAccessAssertion(request, env, options));
}
