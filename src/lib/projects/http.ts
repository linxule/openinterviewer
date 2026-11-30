import { NextResponse } from 'next/server';
import { getRequestContext } from '../researcherContext';
import { workspaceUnavailableResponse } from '../researcherAccess';
import { deploymentNotReadyResponse } from '../runtime/readinessGate';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '../canonicalStudy';
import { readBoundedBytes, readBoundedJsonObject } from '../requestBody';
import { logRequestFailure } from '../requestLog';
import type { WorkspaceStorePort } from '../storage/types';
import type { ProjectsStorePort, ProjectOutcome } from './types';
import { closed, normalizeProjectName } from './validation';
import { noStoreJson } from '@/lib/noStoreJson';

export function invalidProjectRequest() { return noStoreJson({ error: 'Invalid project request.' }, 400); }
export async function withProjects(route: string, write: boolean, action: (store: ProjectsStorePort, workspace: WorkspaceStorePort) => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await (async () => {
      const notReady = deploymentNotReadyResponse(route);
      if (notReady) return notReady;
      const access = await getRequestContext();
      const unavailable = workspaceUnavailableResponse(access);
      if (unavailable) return unavailable;
      if (!access.authorized || !access.context) return noStoreJson({ error: 'Unauthorized' }, 401);
      const readiness = await access.context.store.readiness();
      if (readiness.status === 'held') return projectOutcomeResponse(readiness, route);
      if (readiness.status !== 'ready') return projectOutcomeResponse({ status: 'unavailable' }, route);
      if (write && readiness.maintenance !== 'open') return projectOutcomeResponse({ status: 'held', reason: 'maintenance' }, route);
      return action(access.context.store.projects, access.context.store);
    })();
  } catch (error) {
    logRequestFailure({ event: 'route.failure', route, status: 500 }, error);
    response = noStoreJson({ error: 'Project operation failed.' }, 500);
  }
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
export function projectOutcomeResponse(outcome: ProjectOutcome, route: string): NextResponse {
  switch (outcome.status) {
    case 'ok': return noStoreJson({ projects: outcome.projects, memberships: outcome.memberships, studyIds: outcome.studyIds });
    case 'found': return noStoreJson({ project: outcome.project, studyIds: outcome.studyIds });
    case 'created': case 'updated': return noStoreJson({ project: outcome.project });
    case 'deleted': return noStoreJson({ deleted: true });
    case 'assigned': return noStoreJson({ studyId: outcome.studyId, projectId: outcome.projectId });
    case 'held': return workspaceHeldResponse({ route, reason: outcome.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    case 'not-found': return noStoreJson({ error: 'Project not found.', code: 'PROJECT_NOT_FOUND' }, 404);
    case 'study-not-found': return noStoreJson({ error: 'Study not found.', code: 'STUDY_NOT_FOUND' }, 404);
    case 'persist-guard': return noStoreJson({ error: 'Study deletion is pending.', code: 'STUDY_PERSIST_PENDING' }, 409);
    case 'too-large': return noStoreJson({ error: 'Project collection is too large.', code: 'PROJECT_COLLECTION_TOO_LARGE' }, 413);
    case 'quota': return noStoreJson({ error: 'Project limit reached.', code: 'PROJECT_LIMIT_REACHED' }, 409);
    case 'conflict': return noStoreJson({ error: 'Project ID conflict.', code: 'PROJECT_ID_CONFLICT' }, 409);
    case 'unavailable': case 'ambiguous': return noStoreJson({ retryable: true, reason: outcome.status }, 503);
  }
}
export async function projectBody(request: Request) {
  return readBoundedJsonObject(request, 128 * 1024);
}
export async function projectNameBody(request: Request): Promise<{ name: string } | NextResponse> {
  const parsed = await projectBody(request);
  if (!parsed.ok) return noStoreJson({ error: 'Invalid project request.' }, parsed.status);
  const name = normalizeProjectName(parsed.value.name);
  return closed(parsed.value, ['name']) && name !== null ? { name } : invalidProjectRequest();
}
export async function emptyProjectBody(request: Request): Promise<NextResponse | null> {
  const raw = await readBoundedBytes(request, 1024);
  if (!raw.ok) return noStoreJson({ error: 'Invalid project request.' }, raw.status);
  return raw.bytes.byteLength === 0 ? null : invalidProjectRequest();
}
