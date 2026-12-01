// Shared HTTP request entry and reply mapping for 6.0 Export v2 routes.

import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { noStoreJson } from '@/lib/noStoreJson';
import type { Actor } from '@/lib/people/types';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { currentWorkerInvocation } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import type { WorkspaceHoldReason } from '@/lib/storage/types';
import { exportChangedResponse, exportUnavailableResponse } from '../studyTranscriptsSource';
import { ZipLimitError } from '../zipStream';
import { resolveExportActor } from './actor';

export interface AuthorizedExportContext {
  actor: Extract<Actor, { kind: 'person' }>;
  methods: WorkspaceMethods;
}

export async function withExportActor(
  request: Request,
  route: string,
  handler: (ctx: AuthorizedExportContext) => Promise<Response>,
): Promise<Response> {
  try {
    const env = currentWorkerInvocation()?.env;
    const auth = await resolveExportActor(request, env);
    if (!auth.ok) {
      if (auth.reason === 'sign-in-not-configured') {
        return noStoreJson({ error: 'Sign-in is not configured.' }, 503);
      }
      if (auth.reason === 'service-token') {
        return noStoreJson({ error: 'Forbidden' }, 403);
      }
      return noStoreJson({ error: 'Unauthorized' }, 401);
    }

    let methods: WorkspaceMethods;
    try {
      methods = createDurableWorkspaceMethods(durableWorkspaceSettings());
    } catch (err) {
      if (err instanceof WorkspaceStoreUnavailableError) {
        logRequestFailure({ event: 'workspace.store', route, reason: 'binding-missing' }, err);
        return noStoreJson({ error: 'Workspace storage is not configured.', retryable: false }, 503);
      }
      throw err;
    }

    return await handler({ actor: auth.actor, methods });
  } catch (error) {
    logRequestFailure(
      {
        event: 'route.failure',
        route,
        method: 'GET',
        status: 503,
        requestId: createRequestId(request.headers.get('x-request-id')),
      },
      error,
    );
    return exportUnavailableResponse();
  }
}

export function mapExportNonSuccessResponse(
  reply:
    | { status: 'forbidden' | 'not-found' | 'invalid' | 'unavailable' | 'changed' }
    | { status: 'held'; reason: WorkspaceHoldReason },
  route: string,
  notFoundMessage: string,
): Response {
  switch (reply.status) {
    case 'forbidden':
      return noStoreJson({ error: 'Forbidden' }, 403);
    case 'not-found':
      return noStoreJson({ error: notFoundMessage }, 404);
    case 'invalid':
      return noStoreJson({ error: 'Malformed export request.' }, 400);
    case 'changed':
      return exportChangedResponse();
    case 'held':
      return workspaceHeldResponse({
        route,
        reason: reply.reason,
        ...RESEARCHER_WORKSPACE_HELD_COPY,
      });
    case 'unavailable':
      return exportUnavailableResponse();
  }
}

export function logStreamExportError(route: string, error: unknown): void {
  const reason = error instanceof ZipLimitError
    ? 'too-large'
    : error instanceof Error && error.name === 'ExportStorageUnavailableError'
      ? 'unavailable'
      : undefined;
  logRequestFailure(
    {
      event: 'route.failure',
      route,
      method: 'GET',
      ...(reason ? { reason } : {}),
    },
    error,
  );
}
