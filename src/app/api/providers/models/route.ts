// GET /api/providers/models - Researcher-authenticated live provider model and
// thinking-capability catalog discovered through the installation's Cloudflare
// AI Gateway (with 15-minute cache and static SDK fallback). Never returns or
// logs keys or raw upstream error messages.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { noStoreJson } from '@/lib/noStoreJson';
import { discoverProviderCatalog } from '@/lib/providers/catalog';
import { createRequestId, logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';

const ROUTE = '/api/providers/models';

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return notReady;

    const env = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
    const auth = await resolveResearcherActor(request, env);
    if (auth.status === 'unauthenticated') return noStoreJson({ status: 'signed-out' }, 401);
    if (auth.status === 'service-token') return noStoreJson({ status: 'forbidden' }, 403);
    if (auth.status === 'sign-in-not-configured') {
      logRequestEvent({ event: 'admission.identity', route: ROUTE, method: 'GET', status: 503, reason: 'not-configured' });
      return noStoreJson({ status: 'unavailable', retryable: false }, 503);
    }

    let methods;
    try {
      methods = createDurableWorkspaceMethods(durableWorkspaceSettings());
    } catch (error) {
      if (error instanceof WorkspaceStoreUnavailableError) {
        logRequestFailure({ event: 'workspace.store', route: ROUTE, method: 'GET', status: 503, reason: error.reason }, error);
        return noStoreJson({ status: 'unavailable', retryable: false }, 503);
      }
      throw error;
    }

    const me = await methods.whoAmI({ actor: auth.actor });
    if (me.status === 'held') {
      return workspaceHeldResponse({
        route: ROUTE,
        reason: me.reason,
        ...RESEARCHER_WORKSPACE_HELD_COPY,
        body: { status: 'held' },
      });
    }
    if (me.status === 'unavailable') {
      return noStoreJson({ status: 'unavailable', retryable: true }, 503);
    }
    if (me.status !== 'person') {
      return noStoreJson({ status: 'forbidden' }, 403);
    }

    const catalog = await discoverProviderCatalog(env, { route: ROUTE });
    return noStoreJson(catalog, 200);
  } catch (error) {
    logRequestFailure(
      {
        event: 'route.failure',
        route: ROUTE,
        method: 'GET',
        status: 500,
        requestId: createRequestId(request.headers.get('x-request-id')),
      },
      error,
    );
    return noStoreJson({ status: 'unavailable', retryable: true }, 500);
  }
}
