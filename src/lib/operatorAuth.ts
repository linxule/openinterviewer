// Operator authority for /api/operator/*.
//
// In 6.0 with Cloudflare Access (`verifyOperatorAccessAssertion`), an operator
// request requires two independent secrets checked before any storage call:
//  1. `OPERATOR_TOKEN` in the current Worker invocation's env (>= 32 chars,
//     non-placeholder), matched in constant time against `Authorization: Bearer <token>`;
//  2. a valid RS256 `Cf-Access-Jwt-Assertion` service token verified against
//     `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_OPERATOR_AUD` (never a person's
//     email token, and never sharing `CF_ACCESS_AUD` or `OPERATOR_TOKEN`).
//
// Until Wave 2 switch-over updates the 5.x artifact/restart harnesses' fixture
// env (which bind `SESSION_SECRET` and no `CF_ACCESS_*` variables),
// `operatorAuthorityRefusal` delegates to `verifyOperatorAccessAssertion`
// whenever any `CF_ACCESS_*` variable is present in the Worker env or
// `SESSION_SECRET` is absent, and otherwise runs the 5.x recent-session check.
// Every decision, accepted or refused, is logged as one allowlisted
// `operator.action` event without content.

import { createHash, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  verifyServiceAccessAssertion,
  type AccessVerifyOptions,
} from './accessAuth';
import { SESSION_COOKIE_NAME, verifySessionToken } from './auth';
import { logRequestEvent, type RequestLogReason } from './requestLog';
import { hasRecentResearcherSession } from './researcherContext';
import { currentWorkerInvocation, type WorkerEnv } from './runtime/workerInvocation';
import { SECRET_PLACEHOLDERS } from './deploymentConfig';
import { noStoreJson } from '@/lib/noStoreJson';

export const OPERATOR_SESSION_MAX_AGE_SECONDS = 15 * 60;
export const MIN_OPERATOR_TOKEN_LENGTH = 32;
/** Longest Authorization header value considered; anything longer is refused unread. */
const MAX_AUTHORIZATION_LENGTH = 1024;

export type OperatorOperation =
  | 'status'
  | 'maintenance'
  | 'backup.export'
  | 'backup.import'
  | 'recovery.activate'
  | 'recovery.restore';

export type OperatorRequestLabel = {
  route: string;
  method: 'GET' | 'POST';
  operation: OperatorOperation;
};

export function logOperatorAction(
  label: OperatorRequestLabel,
  status: number,
  reason?: RequestLogReason,
): void {
  logRequestEvent({
    event: 'operator.action',
    route: label.route,
    method: label.method,
    operation: label.operation,
    status,
    ...(reason ? { reason } : {}),
  });
}

/** A refusal: logged, then returned. */
export function operatorRefusal(
  label: OperatorRequestLabel,
  status: number,
  body: Record<string, unknown>,
  reason?: RequestLogReason,
  headers?: Record<string, string>,
): NextResponse {
  logOperatorAction(label, status, reason);
  return noStoreJson(body, status, headers);
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time token comparison. Both sides are hashed first so the compared
 * buffers always have equal length, whatever was presented.
 */
export function operatorTokensMatch(presented: string, configured: string): boolean {
  return timingSafeEqual(digest(presented), digest(configured));
}

function configuredOperatorToken(env: WorkerEnv | undefined): string | null {
  const value = env?.OPERATOR_TOKEN;
  if (typeof value !== 'string') return null;
  if (value.length < MIN_OPERATOR_TOKEN_LENGTH || value.trim() !== value || SECRET_PLACEHOLDERS.test(value)) return null;
  return value;
}

function presentedBearerToken(header: string | null): string | null {
  if (header === null || header.length > MAX_AUTHORIZATION_LENGTH) return null;
  const match = /^Bearer ([\x21-\x7e]+)$/.exec(header);
  return match ? match[1] : null;
}

function bearerTokenRefusal(
  request: Request,
  env: WorkerEnv | undefined,
  label: OperatorRequestLabel,
): { configured: string; refusal: null } | { configured: null; refusal: NextResponse } {
  const configured = configuredOperatorToken(env);
  if (!configured) {
    return {
      configured: null,
      refusal: operatorRefusal(
        label,
        503,
        {
          error: 'Operator access is not configured for this deployment.',
          code: 'OPERATOR_NOT_CONFIGURED',
          retryable: false,
        },
        'not-configured',
      ),
    };
  }

  const presented = presentedBearerToken(request.headers.get('authorization'));
  // Compare even when nothing usable was presented, so a missing and a wrong
  // token take the same path.
  const tokenMatches = operatorTokensMatch(presented ?? '', configured) && presented !== null;
  if (!tokenMatches) {
    return {
      configured: null,
      refusal: operatorRefusal(
        label,
        401,
        { error: 'Operator authorization required.', code: 'OPERATOR_UNAUTHORIZED' },
        'invalid',
        { 'WWW-Authenticate': 'Bearer' },
      ),
    };
  }
  return { configured, refusal: null };
}

/**
 * 6.0 operator authority: `OPERATOR_TOKEN` bearer secret + Cloudflare Access
 * service token (`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_OPERATOR_AUD`) as two
 * independent credentials. Returns `null` when authorized, otherwise the
 * logged refusal response.
 */
export async function verifyOperatorAccessAssertion(
  request: Request,
  label: OperatorRequestLabel,
  options?: AccessVerifyOptions,
): Promise<NextResponse | null> {
  const env = currentWorkerInvocation()?.env;
  const bearer = bearerTokenRefusal(request, env, label);
  if (bearer.refusal) return bearer.refusal;

  const operatorAud = typeof env?.[ACCESS_OPERATOR_AUD_ENV] === 'string' ? env[ACCESS_OPERATOR_AUD_ENV].trim() : '';
  if (!env || (operatorAud && operatorTokensMatch(operatorAud, bearer.configured))) {
    return operatorRefusal(
      label,
      503,
      {
        error: 'Sign-in is not configured.',
        code: 'SIGN_IN_NOT_CONFIGURED',
        retryable: false,
      },
      'not-configured',
    );
  }

  const access = await verifyServiceAccessAssertion(request, env, options);
  if (access.status === 'sign-in-not-configured') {
    return operatorRefusal(
      label,
      503,
      {
        error: 'Sign-in is not configured.',
        code: 'SIGN_IN_NOT_CONFIGURED',
        retryable: false,
      },
      'not-configured',
    );
  }
  if (access.status === 'person-token') {
    return operatorRefusal(
      label,
      403,
      {
        error: 'The operator route requires a service token, not a person.',
        code: 'SERVICE_TOKEN_REQUIRED',
      },
      'invalid',
    );
  }
  if (access.status !== 'authenticated') {
    return operatorRefusal(
      label,
      401,
      { error: 'Operator service token required.', code: 'SIGN_IN_REQUIRED' },
      'invalid',
    );
  }
  return null;
}

function usesAccessOperatorAuth(env: WorkerEnv | undefined): boolean {
  if (!env) return false;
  if (env[ACCESS_TEAM_DOMAIN_ENV] !== undefined || env[ACCESS_OPERATOR_AUD_ENV] !== undefined) {
    return true;
  }
  const sessionSecret = env.SESSION_SECRET;
  return typeof sessionSecret !== 'string' || sessionSecret.trim() === '';
}

/**
 * Null when the request carries operator authority, otherwise the refusal
 * response to return unchanged.
 */
export async function operatorAuthorityRefusal(
  request: Request,
  label: OperatorRequestLabel,
  options?: AccessVerifyOptions,
): Promise<NextResponse | null> {
  const env = currentWorkerInvocation()?.env;
  if (usesAccessOperatorAuth(env)) {
    return verifyOperatorAccessAssertion(request, label, options);
  }

  const bearer = bearerTokenRefusal(request, env, label);
  if (bearer.refusal) return bearer.refusal;

  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const session = sessionCookie ? await verifySessionToken(sessionCookie) : { valid: false as const };
  if (!session.valid) {
    return operatorRefusal(
      label,
      401,
      { error: 'Researcher sign-in required.', code: 'SIGN_IN_REQUIRED' },
      'invalid',
    );
  }
  const recent = hasRecentResearcherSession(
    { issuedAt: session.issuedAt },
    OPERATOR_SESSION_MAX_AGE_SECONDS,
  );
  if (!recent) {
    return operatorRefusal(
      label,
      403,
      {
        error: 'Sign in again: operator actions need a researcher sign-in from the last 15 minutes.',
        code: 'RECENT_SIGN_IN_REQUIRED',
      },
      'expired',
    );
  }
  return null;
}
