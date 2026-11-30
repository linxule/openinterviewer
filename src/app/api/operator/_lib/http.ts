// Shared HTTP translation for /api/operator/* routes. Every response is JSON
// with `Cache-Control: no-store`; every outcome is logged once as an
// allowlisted `operator.action` event without content.
//
// Deployment-readiness gate exemptions, exactly:
//  - GET status, GET backup (reads that diagnose or rescue a held workspace);
//  - POST backup/import and POST recovery/activate (they act only inside the
//    `recovery` hold, which the object enforces);
//  - POST recovery/restore (only inside the `frozen` or `recovery` hold, with
//    the epoch already rotated, so the restored storage stays inert);
//  - POST maintenance whose transition tightens the hold (open → draining,
//    any state → frozen or recovery).
// A maintenance transition that enables more work — to `open`, or to
// `draining` from `frozen`/`recovery` — passes deploymentNotReadyResponse
// first, so a not-ready deployment is never reopened. Operator authority
// (target, OPERATOR_TOKEN, recent session) applies to every call either way.

import type { NextResponse } from 'next/server';
import { readBoundedJsonObject, requestMediaType } from '@/lib/requestBody';
import { logRequestFailure } from '@/lib/requestLog';
import { HOLD_LOG_REASON } from '@/lib/canonicalStudy';
import {
  logOperatorAction,
  operatorRefusal,
  type OperatorRequestLabel,
} from '@/lib/operatorAuth';
import { isWorkspaceHoldReason, type MaintenanceState } from '@/lib/storage/types';
import type { OperatorRpcResult } from './workspaceRpc';
import { noStoreJson } from '@/lib/noStoreJson';

/**
 * Largest backup import request: one chunk as the exporter wrote it (at most
 * 8 MiB of column bytes per page, plus JSON escaping) and its manifest.
 * Chunks are bound to their manifest descriptors, so the CLI refuses a larger
 * one before sending instead of splitting it. Shared with
 * scripts/cloudflare/operator.mjs, which applies the same bound.
 */
export const MAX_IMPORT_BODY_BYTES = 24 * 1024 * 1024;

/** True when a maintenance transition enables work the current state holds back. */
export function transitionResumesWork(expected: MaintenanceState, next: MaintenanceState): boolean {
  if (next === 'open') return true;
  return next === 'draining' && (expected === 'frozen' || expected === 'recovery');
}

export function isSafeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isCountRecord(value: unknown): value is Record<string, number> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.values(value as Record<string, unknown>).every(isSafeCount);
}

/**
 * A held workspace. `reason` uses the public allowlist ('maintenance' or
 * 'workspace-unavailable'); the authenticated operator also gets the exact
 * hold reason, which is needed to choose the next recovery step.
 */
export function heldResponse(label: OperatorRequestLabel, rawReason: unknown): NextResponse {
  const holdReason = isWorkspaceHoldReason(rawReason) ? rawReason : null;
  return operatorRefusal(
    label,
    503,
    {
      error: 'The workspace is held and refused this operation.',
      code: 'WORKSPACE_HELD',
      retryable: false,
      reason: holdReason === 'maintenance' ? 'maintenance' : 'workspace-unavailable',
      holdReason,
    },
    holdReason ? HOLD_LOG_REASON[holdReason] : 'unavailable',
  );
}

export function notConfiguredResponse(label: OperatorRequestLabel): NextResponse {
  return operatorRefusal(
    label,
    503,
    {
      error: 'Workspace storage is not configured for this deployment.',
      code: 'WORKSPACE_NOT_CONFIGURED',
      retryable: false,
    },
    'binding-missing',
  );
}

/** A read that could not be established; repeating it is always safe. */
export function readUnavailableResponse(label: OperatorRequestLabel): NextResponse {
  return operatorRefusal(
    label,
    503,
    { error: 'Workspace storage is temporarily unavailable.', code: 'WORKSPACE_UNAVAILABLE', retryable: true },
    'unavailable',
  );
}

/** A mutation whose outcome is unknown: it may have committed. */
export function outcomeUnknownResponse(label: OperatorRequestLabel, next: string): NextResponse {
  return operatorRefusal(
    label,
    503,
    { error: `The outcome is unknown. ${next}`, code: 'OUTCOME_UNKNOWN', retryable: true },
    'unknown-outcome',
  );
}

/** Shared handling of the non-reply RPC results. */
export function rpcFailureResponse(
  label: OperatorRequestLabel,
  result: Exclude<OperatorRpcResult, { kind: 'reply' }>,
  onFailed: () => NextResponse,
): NextResponse {
  return result.kind === 'not-configured' ? notConfiguredResponse(label) : onFailed();
}

export function badRequest(label: OperatorRequestLabel, error: string): NextResponse {
  return operatorRefusal(label, 400, { error, code: 'INVALID_REQUEST' }, 'invalid');
}

export function conflict(label: OperatorRequestLabel, body: Record<string, unknown>): NextResponse {
  return operatorRefusal(label, 409, body);
}

export function accepted(label: OperatorRequestLabel, body: Record<string, unknown>): NextResponse {
  logOperatorAction(label, 200);
  return noStoreJson(body, 200);
}

export function internalFailure(label: OperatorRequestLabel, error: unknown): NextResponse {
  logRequestFailure({ event: 'route.failure', route: label.route, method: label.method, status: 500 }, error);
  logOperatorAction(label, 500);
  return noStoreJson({ error: 'Operator request failed.', code: 'INTERNAL' }, 500);
}

export type OperatorBody =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; response: NextResponse };

/**
 * A bounded JSON object body. POST requires `Content-Type: application/json`
 * (415), the byte bound (413) and a JSON object whose keys are all allowed
 * (400).
 */
export async function readOperatorBody(
  request: Request,
  label: OperatorRequestLabel,
  maximumBytes: number,
  allowedKeys: ReadonlyArray<string>,
): Promise<OperatorBody> {
  if (requestMediaType(request) !== 'application/json') {
    return {
      ok: false,
      response: operatorRefusal(label, 415, { error: 'Content-Type must be application/json.', code: 'UNSUPPORTED_MEDIA_TYPE' }, 'invalid'),
    };
  }
  const parsed = await readBoundedJsonObject(request, maximumBytes);
  if (!parsed.ok) {
    return {
      ok: false,
      response: parsed.status === 413
        ? operatorRefusal(label, 413, { error: 'Request body is too large.', code: 'BODY_TOO_LARGE' }, 'too-large')
        : badRequest(label, 'Request body must be a JSON object.'),
    };
  }
  const unexpected = Object.keys(parsed.value).filter((key) => !allowedKeys.includes(key));
  if (unexpected.length > 0) {
    return { ok: false, response: badRequest(label, 'Request body has unexpected fields.') };
  }
  return { ok: true, value: parsed.value };
}
