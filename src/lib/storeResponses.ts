// Maintenance gate and link-store failure mapping for HTTP routes.

import { NextResponse } from 'next/server';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from './canonicalStudy';
import {
  OPERATION_STATES,
  type MaintenanceState,
  type StoreReadiness,
} from './storage/types';

export const RESEARCHER_MUTATION_STATES = OPERATION_STATES['researcher-mutation'];
export const PAID_CALL_STATES = OPERATION_STATES['researcher-ai'];

/**
 * A readiness result that is not `unavailable` mapped to the researcher
 * held-workspace response (canonicalStudy.workspaceHeldResponse), or null when
 * the request class may proceed in the current maintenance state.
 */
export function mapReadinessHold(
  readiness: Exclude<StoreReadiness, { status: 'unavailable' }>,
  allowed: ReadonlyArray<MaintenanceState>,
  route: string,
): NextResponse | null {
  const copy = RESEARCHER_WORKSPACE_HELD_COPY;
  if (readiness.status === 'held') return workspaceHeldResponse({ route, reason: readiness.reason, ...copy });
  return allowed.includes(readiness.maintenance)
    ? null
    : workspaceHeldResponse({ route, reason: 'maintenance', ...copy });
}

/**
 * A link store result that could not be established (`unavailable`, or a
 * possibly-committed `ambiguous`), as the retryable 503 each audience
 * receives; null for every other result.
 */
export function linkStorageFailureResponse(
  result: { status: string },
  audience: 'researcher' | 'participant',
  extra: Record<string, unknown> = {},
  headers?: HeadersInit,
): NextResponse | null {
  if (result.status !== 'unavailable' && result.status !== 'ambiguous') return null;
  const error = audience === 'participant'
    ? 'Unable to verify study status. Please try again later.'
    : 'Unable to verify study authority';
  return NextResponse.json({ ...extra, error, retryable: true }, { status: 503, headers });
}
