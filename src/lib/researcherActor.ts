// Resolves the verified person behind a researcher request.
//
// Production and Worker invocations verify `Cf-Access-Jwt-Assertion` with `jose`
// through `verifyResearcherAccessAssertion`, failing closed when sign-in is
// unconfigured or unauthenticated and refusing service tokens. Under `next dev`
// outside any Worker invocation, loopback requests without an Access assertion
// mint and verify an ephemeral RS256 development assertion through the same
// verification path so researcher screens run locally.

import { noStoreJson } from './noStoreJson';
import {
  ACCESS_ASSERTION_HEADER,
  verifyResearcherAccessAssertion,
  type AccessResearcherAuthResult,
  type AccessVerifyOptions,
} from './accessAuth';
import { isLocalHostname } from './appBaseUrl';
import { normalizeEmail } from './people/email';
import type { Actor } from './people/types';
import { currentWorkerInvocation, type WorkerEnv } from './runtime/workerInvocation';

export function researcherMutationRefusal(request: Request) {
  const origin = request.headers.get('origin');
  const expectedOrigin = currentWorkerInvocation()?.requestOrigin ?? new URL(request.url).origin;
  if (origin !== null && origin !== expectedOrigin) {
    return noStoreJson({ status: 'forbidden', error: 'Cross-origin request refused.' }, 403);
  }
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return noStoreJson({ status: 'invalid', error: 'Content-Type must be application/json.' }, 415);
  }
  return null;
}

export type PersonActor = Extract<Actor, { kind: 'person' }>;

export type ResearcherActorOutcome =
  | { status: 'person'; actor: PersonActor }
  | { status: 'service-token' }
  | { status: 'unauthenticated' }
  | { status: 'sign-in-not-configured' };

export type ResearcherActorVerifier = (
  request: Request,
  env: WorkerEnv,
  options?: AccessVerifyOptions,
) => Promise<ResearcherActorOutcome> | ResearcherActorOutcome;

/** Non-global symbol so only in-process test harnesses can attach a scripted verifier to `env`. */
export const RESEARCHER_ACTOR_VERIFIER = Symbol('openinterviewer.researcher-actor-verifier');

/** Normalized person actor for a valid email address, or null. */
export function personActor(value: unknown): PersonActor | null {
  const email = normalizeEmail(value);
  return email === null ? null : { kind: 'person', email };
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
  if (result.status === 'authenticated') return { status: 'person', actor: result.actor };
  if (result.status === 'service-token') return { status: 'service-token' };
  if (result.status === 'sign-in-not-configured') return { status: 'sign-in-not-configured' };
  return { status: 'unauthenticated' };
}

export async function resolveResearcherActor(
  request: Request,
  env: WorkerEnv = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv),
  verifierOrOptions?: ResearcherActorVerifier | AccessVerifyOptions,
  options: AccessVerifyOptions = {},
): Promise<ResearcherActorOutcome> {
  const verifier = typeof verifierOrOptions === 'function'
    ? verifierOrOptions
    : (env as Record<symbol, unknown>)[RESEARCHER_ACTOR_VERIFIER] as ResearcherActorVerifier | undefined;
  if (typeof verifierOrOptions === 'object') options = verifierOrOptions;
  if (verifier) return normalizeOutcome(await verifier(request, env, options));

  if (
    process.env.NODE_ENV === 'development'
    && isLoopbackDevRequest(request)
  ) {
    if (request.headers.has(ACCESS_ASSERTION_HEADER) || (options.allowBearer && request.headers.has('authorization'))) {
      const verified = await verifyResearcherAccessAssertion(request, env, options);
      if (!options.allowBearer || verified.status !== 'sign-in-not-configured') return fromAccessResult(verified);
      const { verifyLoopbackDevResearcherAssertion } = await import('./accessDevJwks');
      const dev = await verifyLoopbackDevResearcherAssertion(request, options);
      return dev ? fromAccessResult(dev) : fromAccessResult(verified);
    }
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
