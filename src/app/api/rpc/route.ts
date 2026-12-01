// POST /api/rpc - Single typed researcher RPC boundary forwarding the 6.0
// researcher methods in src/lib/storage/methods.ts to WORKSPACE_STORE.
// Injects server-owned `actor`, `now` and `budget`; composes full participant
// URLs for `createLink` so a bare link code never reaches the browser.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getAppBaseUrl } from '@/lib/appBaseUrl';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { sha256Hex } from '@/lib/digest';
import { noStoreJson } from '@/lib/noStoreJson';
import { PROTOCOL_LIMITS } from '@/lib/protocol/validate';
import { BODY_TOO_LARGE_ERROR, declaresMoreThan, readBoundedJsonObject } from '@/lib/requestBody';
import { createRequestId, logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { resolveResearcherActor, type PersonActor } from '@/lib/researcherActor';
import { RESEARCHER_AI_POLICY } from '@/lib/researcherAiBudget';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import {
  METHOD_WRITES,
  RESEARCHER_RPC_METHODS,
  type Budget,
  type MethodInput,
  type ResearcherRpcMethod,
  type WorkspaceMethods,
} from '@/lib/storage/methods';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import { RESEARCHER_AI_KEY_PREFIX } from '@/lib/storage/types';

const ROUTE = '/api/rpc';
/** Admits a maximum-size 512 KiB protocol plus the RPC envelope; rejects larger bodies before buffering. */
const MAX_RPC_BODY_BYTES = PROTOCOL_LIMITS.bytes + 32 * 1024;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isResearcherRpcMethod(value: unknown): value is ResearcherRpcMethod {
  return typeof value === 'string' && Object.hasOwn(RESEARCHER_RPC_METHODS, value);
}

function appOriginFrom(env: WorkerEnv): string {
  const configured = typeof env.APP_BASE_URL === 'string' ? env.APP_BASE_URL : process.env.APP_BASE_URL;
  return getAppBaseUrl({ APP_BASE_URL: configured });
}

async function budgetFor(method: 'requestReading' | 'requestCrossCase', actor: PersonActor): Promise<Budget> {
  const operation = method === 'requestReading' ? 'analysis' : 'aggregate';
  const policy = RESEARCHER_AI_POLICY[operation];
  const personSubject = await sha256Hex(`researcher-person\u0000${actor.email}`);
  return {
    counters: [
      {
        key: `${RESEARCHER_AI_KEY_PREFIX}${operation}:person:${policy.session.windowSeconds}:${personSubject}`,
        ...policy.session,
      },
      {
        key: `${RESEARCHER_AI_KEY_PREFIX}${operation}:researcher:${policy.researcher.windowSeconds}:workspace`,
        ...policy.researcher,
      },
    ],
  };
}

function replyHttpStatus(status: string): number {
  switch (status) {
    case 'invalid':
      return 400;
    case 'forbidden':
    case 'not-yours':
      return 403;
    case 'not-found':
      return 404;
    case 'stale':
    case 'conflict':
    case 'key-reused':
    case 'already-member':
    case 'already-seeded':
    case 'has-participant-data':
    case 'is-owner':
    case 'not-member':
    case 'last-owner':
    case 'not-empty':
    case 'quota-exceeded':
    case 'state-changed':
    case 'busy':
    case 'empty':
      return 409;
    case 'too-long':
    case 'bad-span':
      return 422;
    case 'limited':
      return 429;
    case 'unavailable':
    case 'ambiguous':
      return 503;
    default:
      return 200;
  }
}

function replyResponse(reply: { status: string }): NextResponse {
  if (reply.status === 'held') {
    const held = reply as Extract<Awaited<ReturnType<WorkspaceMethods['readStudy']>>, { status: 'held' }>;
    return workspaceHeldResponse({
      route: ROUTE,
      reason: held.reason,
      ...RESEARCHER_WORKSPACE_HELD_COPY,
      body: { status: 'held' },
    });
  }
  const retryAfter = (reply as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  const headers: Record<string, string> = typeof retryAfter === 'number' && Number.isFinite(retryAfter)
    ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) }
    : {};
  return noStoreJson(reply, replyHttpStatus(reply.status), headers);
}

export async function POST(request: Request): Promise<NextResponse> {
  if (declaresMoreThan(request, MAX_RPC_BODY_BYTES)) {
    return noStoreJson({ status: 'invalid', error: BODY_TOO_LARGE_ERROR }, 413);
  }

  try {
    const env = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
    const auth = await resolveResearcherActor(request, env);
    if (auth.status === 'unauthenticated') return noStoreJson({ status: 'signed-out' }, 401);
    if (auth.status === 'service-token') return noStoreJson({ status: 'forbidden' }, 403);
    if (auth.status === 'sign-in-not-configured') {
      logRequestEvent({ event: 'admission.identity', route: ROUTE, status: 503, reason: 'not-configured' });
      return noStoreJson({ status: 'unavailable', retryable: false }, 503);
    }

    const parsed = await readBoundedJsonObject(request, MAX_RPC_BODY_BYTES);
    if (!parsed.ok) {
      return noStoreJson(
        { status: 'invalid', error: parsed.status === 413 ? BODY_TOO_LARGE_ERROR : 'Invalid request body' },
        parsed.status,
      );
    }

    const { method, input: rawInput } = parsed.value;
    if (!isResearcherRpcMethod(method)) return noStoreJson({ status: 'invalid' }, 400);
    if (rawInput !== undefined && !isPlainObject(rawInput)) return noStoreJson({ status: 'invalid' }, 400);

    if (METHOD_WRITES[method]) {
      const notReady = deploymentNotReadyResponse(ROUTE);
      if (notReady) return notReady;
    }

    let methods: WorkspaceMethods;
    try {
      methods = createDurableWorkspaceMethods(durableWorkspaceSettings());
    } catch (error) {
      if (error instanceof WorkspaceStoreUnavailableError) {
        logRequestFailure({ event: 'workspace.store', route: ROUTE, method: 'POST', status: 503, reason: error.reason }, error);
        return noStoreJson({ status: 'unavailable', retryable: false }, 503);
      }
      throw error;
    }

    const { actor } = auth;
    // Strip any client-supplied server fields before constructing the RPC input.
    const { actor: _actor, now: _now, budget: _budget, ...clientFields } = rawInput ?? {};
    const now = Date.now();

    if (method === 'whoAmI') {
      const reply = await methods.whoAmI({ actor });
      if (reply.status === 'unknown') return noStoreJson({ status: 'unknown', email: actor.email }, 200);
      return replyResponse(reply);
    }

    if (method === 'createLink') {
      const origin = appOriginFrom(env);
      const reply = await methods.createLink({
        ...(clientFields as Omit<MethodInput<'createLink'>, 'actor' | 'now'>),
        actor,
        now,
      });
      if (reply.status === 'created') {
        const { code, ...rest } = reply;
        return noStoreJson({ ...rest, url: `${origin}/p/${code}` }, 200);
      }
      return replyResponse(reply);
    }

    const injected = RESEARCHER_RPC_METHODS[method];
    const rpcInput = injected === 'budget'
      ? { ...clientFields, actor, now, budget: await budgetFor(method as 'requestReading' | 'requestCrossCase', actor) }
      : injected === 'now'
        ? { ...clientFields, actor, now }
        : { ...clientFields, actor };

    const call = methods[method] as (input: unknown) => Promise<{ status: string }>;
    const reply = await call(rpcInput);
    return replyResponse(reply);
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ status: 'unavailable', retryable: true }, 500);
  }
}
