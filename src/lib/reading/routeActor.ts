// Resolves verified researcher authority, 6.0 WorkspaceMethods, provider keys,
// and person-scoped researcher AI budgets for /api/studies/[id]/{try,followup,ask}.

import { NextResponse } from 'next/server';
import { noStoreJson } from '@/lib/noStoreJson';
import { PROVIDER_KEY_NAMES } from '@/lib/providerRegistry';
import type { AIProviderKeys } from '@/lib/providers';
import { resolveProviderRoute } from '@/lib/providers/endpoint';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { createRequestId, logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { researcherMutationRefusal, resolveResearcherActor, type PersonActor } from '@/lib/researcherActor';
import { personAiCounters } from '@/lib/researcherAiBudget';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods, createDurableWorkspaceStore } from '@/lib/storage/durableObject';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import {
  durableWorkspaceSettings,
  WorkspaceStoreUnavailableError,
} from '@/lib/storage/resolve';
import { mapReadinessHold } from '@/lib/storeResponses';
import type { MaintenanceState, ResearcherAiOperation, WorkspaceHoldReason, WorkspaceStorePort } from '@/lib/storage/types';

type ResolvedAnalysisRoute =
  | {
      ok: true;
      actor: PersonActor;
      store: WorkspaceStorePort;
      methods: WorkspaceMethods;
      keys: AIProviderKeys;
      receiptSecret: string;
    }
  | { ok: false; response: NextResponse };

function providerKeysFromEnv(env: WorkerEnv): AIProviderKeys {
  const inWorker = currentWorkerInvocation() !== null;
  const secret = (name: string): string | null => {
    const raw = env[name] ?? (inWorker ? undefined : process.env[name]);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  };
  const routeSource = inWorker ? env : { ...process.env, ...env };
  const route = resolveProviderRoute(routeSource);
  return {
    geminiApiKey: secret(PROVIDER_KEY_NAMES.gemini),
    anthropicApiKey: secret(PROVIDER_KEY_NAMES.claude),
    openaiApiKey: secret(PROVIDER_KEY_NAMES.openai),
    openrouterApiKey: secret(PROVIDER_KEY_NAMES.openrouter),
    ...(route.ok ? { route: route.route } : {}),
  };
}

async function resolveAnalysisRoute(
  request: Request,
  route: string,
  method: 'GET' | 'POST' | 'PUT',
): Promise<ResolvedAnalysisRoute> {
  const env = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
  const auth = await resolveResearcherActor(request, env);
  if (auth.status === 'unauthenticated') {
    return { ok: false, response: noStoreJson({ status: 'signed-out', error: 'Unauthorized' }, 401) };
  }
  if (auth.status === 'service-token') {
    return { ok: false, response: noStoreJson({ status: 'forbidden', error: 'Forbidden' }, 403) };
  }
  if (auth.status === 'sign-in-not-configured') {
    logRequestEvent({ event: 'admission.identity', route, status: 503, reason: 'not-configured' });
    return { ok: false, response: noStoreJson({ status: 'unavailable', retryable: false }, 503) };
  }

  if (method !== 'GET') {
    const notReady = deploymentNotReadyResponse(route);
    if (notReady) return { ok: false, response: notReady };
  }

  try {
    const settings = durableWorkspaceSettings();
    const store = createDurableWorkspaceStore(settings);
    const methods = createDurableWorkspaceMethods(settings);
    return {
      ok: true,
      actor: auth.actor,
      store,
      methods,
      keys: providerKeysFromEnv(env),
      receiptSecret: settings.rateLimitSalt,
    };
  } catch (error) {
    if (error instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure(
        { event: 'workspace.store', route, method, status: 503, reason: error.reason },
        error,
      );
      return { ok: false, response: noStoreJson({ status: 'unavailable', retryable: false }, 503) };
    }
    throw error;
  }
}

type RouteContext = Extract<ResolvedAnalysisRoute, { ok: true }> & { studyId: string; request: Request };
type ResearcherRoute<T> = {
  route: string;
  failure: { error: string; retryable?: true };
} & (
  | { method: 'GET'; handle(ctx: RouteContext): Promise<NextResponse> }
  | {
      method: 'POST' | 'PUT';
      states: readonly MaintenanceState[];
      readinessTiming: 'before-body' | 'after-parse';
      maxBytes: number;
      invalidBody: string | ((status: 400 | 413) => string);
      parse(body: Record<string, unknown>): T | NextResponse;
      handle(ctx: RouteContext, input: T): Promise<NextResponse>;
    }
);

async function readinessResponse(ctx: RouteContext, states: readonly MaintenanceState[], route: string) {
  const readiness = await ctx.store.readiness();
  return readiness.status === 'unavailable'
    ? noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503)
    : mapReadinessHold(readiness, states, route);
}

/** Auth precedes deployment readiness. A mutation declares whether store readiness precedes or follows validation. */
export function withResearcherRoute<T>(options: ResearcherRoute<T>) {
  const { route, method } = options;
  return async (request: Request, context?: { params: Promise<{ id: string }> }): Promise<NextResponse> => {
    try {
      if (method !== 'GET') {
        const refused = researcherMutationRefusal(request);
        if (refused) return refused;
      }
      const resolved = await resolveAnalysisRoute(request, route, method);
      if (!resolved.ok) return resolved.response;
      const studyId = (await context?.params)?.id ?? new URL(request.url).pathname.split('/')[3] ?? '';
      const ctx = { ...resolved, studyId, request };
      if (options.method === 'GET') return await options.handle(ctx);

      if (options.readinessTiming === 'before-body') {
        const refused = await readinessResponse(ctx, options.states, route);
        if (refused) return refused;
      }
      const body = await readBoundedJsonObject(request, options.maxBytes);
      if (!body.ok) {
        const error = typeof options.invalidBody === 'string' ? options.invalidBody : options.invalidBody(body.status);
        return noStoreJson({ error }, body.status);
      }
      const input = options.parse(body.value);
      if (input instanceof NextResponse) return input;
      if (options.readinessTiming === 'after-parse') {
        const refused = await readinessResponse(ctx, options.states, route);
        if (refused) return refused;
      }
      return await options.handle(ctx, input);
    } catch (error) {
      logRequestFailure({
        event: 'route.failure', route, method, status: 500,
        requestId: createRequestId(request.headers.get('x-request-id')),
      }, error);
      return noStoreJson(options.failure, 500);
    }
  };
}

export type PersonBudgetOutcome =
  | { status: 'admitted' }
  | { status: 'limited'; retryAfterSeconds: number }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export async function chargePersonAiBudget(
  store: Pick<WorkspaceStorePort, 'admitResearcherAiRequest'>,
  operation: ResearcherAiOperation,
  actor: PersonActor,
): Promise<PersonBudgetOutcome> {
  const counters = await personAiCounters(actor.email, operation);
  const outcome = await store.admitResearcherAiRequest({
    operation,
    counters,
    now: Date.now(),
  });
  if (outcome.status === 'admitted') return { status: 'admitted' };
  if (outcome.status === 'limited') {
    return { status: 'limited', retryAfterSeconds: outcome.retryAfterSeconds };
  }
  if (outcome.status === 'held') {
    return { status: 'held', reason: outcome.reason };
  }
  return { status: 'unavailable' };
}
