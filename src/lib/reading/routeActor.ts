// Resolves verified researcher authority + 6.0 WorkspaceMethods for the
// Analysis place's HTTP routes (/followup and /ask). Integration wires the
// verified Access actor here alongside /api/rpc and /try.

import { NextResponse } from 'next/server';
import { noStoreJson } from '@/lib/noStoreJson';
import type { Actor } from '@/lib/people/types';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { getRequestContext, type ResearcherContext } from '@/lib/researcherContext';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { durableWorkspaceSettings } from '@/lib/storage/resolve';

export type ResolvedRouteActor =
  | { ok: true; actor: Actor; context: ResearcherContext; methods: WorkspaceMethods }
  | { ok: false; response: NextResponse };

export async function resolveAnalysisRouteActor(
  request: Request,
  route: string,
  options: { mutation?: boolean } = {},
): Promise<ResolvedRouteActor> {
  void request;
  const gated = await getRequestContext();
  if (!gated.authorized) {
    return { ok: false, response: noStoreJson({ error: gated.error || 'Unauthorized' }, 401) };
  }
  if (options.mutation) {
    const notReady = deploymentNotReadyResponse(route);
    if (notReady) return { ok: false, response: notReady };
  }
  const denied = workspaceUnavailableResponse(gated);
  if (denied) return { ok: false, response: denied };
  if (!gated.context) {
    return { ok: false, response: noStoreJson({ error: gated.error || 'Unauthorized' }, 401) };
  }

  // Until Access sign-in (researcherActor) is connected in integration, fail
  // closed when no verified person identity is available.
  return { ok: false, response: noStoreJson({ error: 'Sign-in identity is not configured.' }, 401) };
}

export function workspaceMethodsForRoute(): WorkspaceMethods {
  return createDurableWorkspaceMethods(durableWorkspaceSettings());
}
