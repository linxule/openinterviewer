// Workspace store results as researcher HTTP responses: loads, collections and
// the maintenance gate each request class must pass.

import type { NextResponse } from 'next/server';
import type { StoredInterview, StoredStudy } from '@/types';
import {
  RESEARCHER_WORKSPACE_HELD_COPY,
  workspaceHeldResponse,
  type WorkspaceHeldCopy,
} from './canonicalStudy';
import type {
  CollectionLoadResult,
  MaintenanceState,
  StoreReadiness,
  WorkspaceHoldReason,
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
 * Maintenance states in which a request class may proceed.
 * Reads run in every state; researcher mutations only while open. Aggregate
 * synthesis ends in a researcher mutation (the aggregate write), so it is
 * refused outside open before the provider is paid. PAID_CALL_STATES is for
 * paid calls that write nothing (follow-up generation): open or draining.
 */
export const RESEARCHER_READ_STATES: ReadonlyArray<MaintenanceState> = ['open', 'draining', 'frozen', 'recovery'];
export const RESEARCHER_MUTATION_STATES: ReadonlyArray<MaintenanceState> = ['open'];
export const PAID_CALL_STATES: ReadonlyArray<MaintenanceState> = ['open', 'draining'];

/**
 * Hold reasons under which the store still serves reads: an
 * operator inspects a restored workspace before activating its recovery
 * epoch (cloudflare/workspace/context.ts `gate(ws, 'read')`). Schema,
 * identity and bootstrap holds refuse reads too.
 */
export const READABLE_HOLD_REASONS: ReadonlyArray<WorkspaceHoldReason> = ['recovery-epoch-mismatch'];

/**
 * A readiness result that is not `unavailable` (callers keep their own
 * unavailable bodies) mapped to the held-workspace response
 * (canonicalStudy.workspaceHeldResponse, with the researcher copy unless the
 * route passes its own), or null when the request class may proceed in the
 * current maintenance state.
 */
export function mapReadinessHold(
  readiness: Exclude<StoreReadiness, { status: 'unavailable' }>,
  allowed: ReadonlyArray<MaintenanceState>,
  route: string,
  copy: WorkspaceHeldCopy = RESEARCHER_WORKSPACE_HELD_COPY,
): NextResponse | null {
  if (readiness.status === 'held') return workspaceHeldResponse({ route, reason: readiness.reason, ...copy });
  return allowed.includes(readiness.maintenance)
    ? null
    : workspaceHeldResponse({ route, reason: 'maintenance', ...copy });
}

/**
 * mapReadinessHold for a researcher read: every maintenance state and a
 * recovery-epoch hold may read (as the store's read gate does); the other
 * holds refuse.
 */
export function mapReadReadinessHold(
  readiness: Exclude<StoreReadiness, { status: 'unavailable' }>,
  route: string,
  copy: WorkspaceHeldCopy = RESEARCHER_WORKSPACE_HELD_COPY,
): NextResponse | null {
  if (readiness.status === 'held' && READABLE_HOLD_REASONS.includes(readiness.reason)) return null;
  return mapReadinessHold(readiness, RESEARCHER_READ_STATES, route, copy);
}

// ---------- Participant links ----------

/**
 * A link store result that could not be established (`unavailable`, or a
 * possibly-committed `ambiguous`), as the 503 each audience receives; null
 * for every other result.
 */
export function linkStorageFailure(
  result: { status: string },
  audience: 'researcher' | 'participant',
): { statusCode: 503; error: string; retryable: true } | null {
  if (result.status !== 'unavailable' && result.status !== 'ambiguous') return null;
  return {
    statusCode: 503,
    error: audience === 'participant'
      ? 'Unable to verify study status. Please try again later.'
      : 'Unable to verify study authority',
    retryable: true,
  };
}
