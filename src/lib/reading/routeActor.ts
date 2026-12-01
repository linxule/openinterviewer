// Resolves verified researcher authority, 6.0 WorkspaceMethods, provider keys,
// and person-scoped researcher AI budgets for /api/studies/[id]/followup and /ask.

import { NextResponse } from 'next/server';
import { sha256Hex } from '@/lib/digest';
import { noStoreJson } from '@/lib/noStoreJson';
import { PROVIDER_KEY_NAMES } from '@/lib/providerRegistry';
import type { AIProviderKeys } from '@/lib/providers';
import { resolveProviderRoute } from '@/lib/providers/endpoint';
import { logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { resolveResearcherActor, type PersonActor } from '@/lib/researcherActor';
import { RESEARCHER_AI_POLICY } from '@/lib/researcherAiBudget';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import {
  durableWorkspaceSettings,
  resolveWorkspaceStore,
  WorkspaceStoreUnavailableError,
} from '@/lib/storage/resolve';
import { RESEARCHER_AI_KEY_PREFIX, type WorkspaceStorePort } from '@/lib/storage/types';

export type ResolvedAnalysisRoute =
  | {
      ok: true;
      actor: PersonActor;
      store: WorkspaceStorePort;
      methods: WorkspaceMethods;
      keys: AIProviderKeys;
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

export async function resolveAnalysisRoute(
  request: Request,
  route: string,
  options: { mutation?: boolean } = {},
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

  if (options.mutation) {
    const notReady = deploymentNotReadyResponse(route);
    if (notReady) return { ok: false, response: notReady };
  }

  try {
    const store = resolveWorkspaceStore();
    const methods = createDurableWorkspaceMethods(durableWorkspaceSettings());
    return {
      ok: true,
      actor: auth.actor,
      store,
      methods,
      keys: providerKeysFromEnv(env),
    };
  } catch (error) {
    if (error instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure(
        { event: 'workspace.store', route, method: options.mutation ? 'POST' : 'GET', status: 503, reason: error.reason },
        error,
      );
      return { ok: false, response: noStoreJson({ status: 'unavailable', retryable: false }, 503) };
    }
    throw error;
  }
}

export type PersonBudgetOutcome =
  | { status: 'admitted' }
  | { status: 'limited'; retryAfterSeconds: number }
  | { status: 'unavailable' };

export async function chargePersonAiBudget(
  store: WorkspaceStorePort,
  operation: 'followup' | 'exploration',
  actor: PersonActor,
): Promise<PersonBudgetOutcome> {
  const policy = RESEARCHER_AI_POLICY[operation];
  const personSubject = await sha256Hex(`researcher-person\u0000${actor.email}`);
  const outcome = await store.admitResearcherAiRequest({
    operation,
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
    now: Date.now(),
  });
  if (outcome.status === 'admitted') return { status: 'admitted' };
  if (outcome.status === 'limited') {
    return { status: 'limited', retryAfterSeconds: outcome.retryAfterSeconds };
  }
  return { status: 'unavailable' };
}
