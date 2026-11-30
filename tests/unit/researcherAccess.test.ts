// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import type { ResearcherContext } from '@/lib/researcherContext';

describe('workspaceUnavailableResponse', () => {
  it('maps a signed-in researcher whose workspace is temporarily unreachable to a retryable 503', async () => {
    const response = workspaceUnavailableResponse({
      authorized: true,
      context: null,
      error: 'Researcher account storage is temporarily unavailable',
      statusCode: 503,
      retryable: true,
    });

    expect(response?.status).toBe(503);
    await expect(response?.json()).resolves.toEqual({
      error: 'Researcher account storage is temporarily unavailable',
      retryable: true,
    });
  });

  it('names a missing workspace configuration and marks it not retryable', async () => {
    const response = workspaceUnavailableResponse({
      authorized: true,
      context: null,
      error: 'Workspace storage is not configured for this deployment.',
      statusCode: 503,
      retryable: false,
      reason: 'not-configured',
    });

    expect(response?.status).toBe(503);
    await expect(response?.json()).resolves.toEqual({
      error: 'Workspace storage is not configured for this deployment.',
      retryable: false,
      reason: 'not-configured',
    });
  });

  it('leaves a missing or invalid session to the route, which answers 401', () => {
    expect(workspaceUnavailableResponse({ authorized: false, context: null, error: 'Unauthorized' })).toBeNull();
    expect(workspaceUnavailableResponse({ authorized: false, context: null, error: 'Session expired or invalid' })).toBeNull();
  });

  it('returns nothing once the workspace context resolved', () => {
    expect(workspaceUnavailableResponse({ authorized: true, context: {} as ResearcherContext })).toBeNull();
  });
});
