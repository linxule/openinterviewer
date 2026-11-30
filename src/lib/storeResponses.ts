// Workspace store results as researcher HTTP responses: loads, collections and
// the maintenance gate each request class must pass.

import { NextResponse } from 'next/server';
import type { StoredInterview, StoredStudy } from '@/types';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from './canonicalStudy';
import {
  OPERATION_STATES,
  type CollectionLoadResult,
  type MaintenanceState,
  type StoreReadiness,
} from './storage/types';

export function mapCollectionLoad<T>(
  loaded: CollectionLoadResult<T>,
  messages: { unavailable: string; tooLarge: string },
): { ok: true; items: T[] } | { ok: false; status: number; body: Record<string, unknown> } {
  if (loaded.status === 'too-large') {
    return { ok: false, status: 413, body: { error: messages.tooLarge } };
  }
  if (loaded.status === 'ok') return { ok: true, items: loaded.items };
  return { ok: false, status: 503, body: { error: messages.unavailable, retryable: true } };
}

export function mapStudyLoad(
  loaded: { status: 'found'; study: StoredStudy } | { status: 'not-found' } | { status: 'unavailable' },
  notFound = 'Study not found',
): { ok: true; study: StoredStudy } | { ok: false; status: number; body: Record<string, unknown> } {
  if (loaded.status === 'unavailable') {
    return {
      ok: false,
      status: 503,
      body: { error: 'Study storage is temporarily unavailable.', retryable: true },
    };
  }
  if (loaded.status === 'not-found') {
    return { ok: false, status: 404, body: { error: notFound } };
  }
  return { ok: true, study: loaded.study };
}

export function mapInterviewLoad(
  loaded: { status: 'found'; interview: StoredInterview } | { status: 'not-found' } | { status: 'unavailable' },
  notFound = 'Interview not found',
): { ok: true; interview: StoredInterview } | { ok: false; status: number; body: Record<string, unknown> } {
  if (loaded.status === 'unavailable') {
    return {
      ok: false,
      status: 503,
      body: { error: 'Interview storage is temporarily unavailable.', retryable: true },
    };
  }
  if (loaded.status === 'not-found') {
    return { ok: false, status: 404, body: { error: notFound } };
  }
  return { ok: true, interview: loaded.interview };
}

// ---------- Maintenance gate ----------

/**
 * Maintenance states in which a request class may proceed, from the store's
 * own matrix. Aggregate synthesis ends in a researcher mutation (the
 * aggregate write), so it is refused outside open before the provider is
 * paid. PAID_CALL_STATES is for paid calls that write nothing (follow-up
 * generation), the states a researcher AI charge is admitted in.
 */
export const RESEARCHER_MUTATION_STATES = OPERATION_STATES['researcher-mutation'];
export const PAID_CALL_STATES = OPERATION_STATES['researcher-ai'];

/**
 * A readiness result that is not `unavailable` (callers keep their own
 * unavailable bodies) mapped to the researcher held-workspace response
 * (canonicalStudy.workspaceHeldResponse), or null when the request class may
 * proceed in the current maintenance state.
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
 * mapReadinessHold for a researcher read: every maintenance state and a
 * recovery-epoch hold may read, as the store's read gate does (an operator
 * inspects a restored workspace before activating its epoch); schema,
 * identity and bootstrap holds refuse.
 */
export function mapReadReadinessHold(
  readiness: Exclude<StoreReadiness, { status: 'unavailable' }>,
  route: string,
): NextResponse | null {
  if (readiness.status === 'held' && readiness.reason === 'recovery-epoch-mismatch') return null;
  return mapReadinessHold(readiness, OPERATION_STATES.read, route);
}

// ---------- Participant links ----------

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
