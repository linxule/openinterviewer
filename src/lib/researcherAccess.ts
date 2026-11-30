import { NextResponse } from 'next/server';
import type { RequestContextResult } from './researcherContext';

/**
 * The refusal for a signed-in researcher whose workspace could not be
 * resolved (503), or null when the route should go on to its own 401 check.
 */
export function workspaceUnavailableResponse(access: RequestContextResult): NextResponse | null {
  if (!access.statusCode || access.context) return null;
  return NextResponse.json(
    {
      error: access.error || 'Researcher service is temporarily unavailable',
      retryable: access.retryable,
      ...(access.reason ? { reason: access.reason } : {}),
    },
    { status: access.statusCode }
  );
}
