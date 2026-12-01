// Shared HTTP translation for a held workspace, used by researcher and
// participant routes: a no-store 503 carrying only the public reason.

import { NextResponse } from 'next/server';
import { logRequestEvent, type RequestLogReason } from './requestLog';
import type { WorkspaceHoldReason } from './storage/types';

/**
 * Public reason codes for a held workspace. `maintenance` is an operator
 * state (draining/frozen/recovery) expected to clear; `workspace-unavailable`
 * covers identity, recovery-epoch, schema and uninitialized holds, which need
 * operator action. Internal hold reasons are never exposed.
 */
export type WorkspaceHoldPublicReason = 'maintenance' | 'workspace-unavailable';

export const HOLD_LOG_REASON: Record<WorkspaceHoldReason, RequestLogReason> = {
  maintenance: 'maintenance-hold',
  'schema-unsupported': 'schema-unsupported',
  'workspace-identity-mismatch': 'workspace-identity-mismatch',
  'workspace-uninitialized': 'not-configured',
  'workspace-unconfigured': 'not-configured',
  'recovery-epoch-mismatch': 'epoch-mismatch',
};

export function workspaceHoldPublicReason(reason: WorkspaceHoldReason): WorkspaceHoldPublicReason {
  return reason === 'maintenance' ? 'maintenance' : 'workspace-unavailable';
}

/** Copy for a held workspace: one message per public reason. */
export type WorkspaceHeldCopy = {
  /** Shown for `maintenance` (and for every hold when `unavailableError` is absent). */
  error: string;
  /** Shown for `workspace-unavailable` holds, which need operator action. */
  unavailableError?: string;
  /** Overrides the policy below for a route that documents why. */
  retryable?: boolean;
};

/**
 * The one HTTP translation of a workspace hold, used by every researcher and
 * participant route: a no-store 503 carrying only the public reason.
 */
export function workspaceHeldResponse(input: WorkspaceHeldCopy & {
  route: string;
  reason: WorkspaceHoldReason;
  body?: Record<string, unknown>;
}): NextResponse {
  const known = Object.prototype.hasOwnProperty.call(HOLD_LOG_REASON, input.reason);
  const publicReason = known ? workspaceHoldPublicReason(input.reason) : 'workspace-unavailable';
  logRequestEvent({
    event: 'workspace.store',
    route: input.route,
    status: 503,
    reason: known ? HOLD_LOG_REASON[input.reason] : 'unavailable',
  });
  return NextResponse.json(
    {
      ...input.body,
      error: publicReason === 'maintenance' ? input.error : input.unavailableError ?? input.error,
      retryable: input.retryable ?? publicReason === 'maintenance',
      reason: publicReason,
    },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** Researcher copy for routes without an action-specific message. */
export const RESEARCHER_WORKSPACE_HELD_COPY: WorkspaceHeldCopy = {
  error: 'This workspace is paused for maintenance. Try again later.',
  unavailableError: 'Workspace storage is unavailable until its operator completes setup or recovery.',
};

// Participant-facing copy never mentions the workspace or its operator.
export const PARTICIPANT_INTERVIEW_HELD_COPY: WorkspaceHeldCopy = {
  error: 'This interview is paused for maintenance. Please try again later.',
  unavailableError: 'This interview is unavailable right now. Please contact the researcher.',
};
