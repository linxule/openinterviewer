import { describe, expect, it } from 'vitest';
import type { ResearcherActorOutcome } from '@/lib/researcherActor';
import {
  analysisQueue, cloudflareEnv, installInvocation, withActorVerifier, type ScriptedWorkspace,
} from '../../fixtures/workerRuntime';

export function researcherRouteGuards(
  name: string,
  request: () => Promise<Response>,
  workspace: ScriptedWorkspace,
  maintenance: 'read' | 'open-only' | 'also-draining',
) {
  describe(name, () => {
    it.each([
      ['unauthenticated', 401, { status: 'signed-out', error: 'Unauthorized' }],
      ['service-token', 403, { status: 'forbidden', error: 'Forbidden' }],
      ['sign-in-not-configured', 503, { status: 'unavailable', retryable: false }],
    ] as const)('refuses %s before deployment readiness or storage', async (status, http, body) => {
      const env = cloudflareEnv({ GEMINI_API_KEY: undefined });
      installInvocation(withActorVerifier({ ...env, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
        (): ResearcherActorOutcome => ({ status })), null);
      const response = await request();
      expect(response.status).toBe(http);
      expect(await response.json()).toEqual(body);
      expect(workspace.calls).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    });

    if (maintenance === 'read') return;
    it.each([
      [{ status: 'held', reason: 'maintenance' }, { reason: 'maintenance', retryable: true }],
      [{ status: 'unavailable' }, { error: 'Study storage is temporarily unavailable.', retryable: true }],
    ])('stops at store readiness for %j', async (readiness, body) => {
      workspace.handlers.readiness = () => readiness;
      const response = await request();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject(body);
      expect(workspace.methods()).toEqual(['readiness']);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('applies its own draining policy', async () => {
      workspace.handlers.readiness = () => ({ status: 'ready', maintenance: 'draining' });
      const response = await request();
      if (maintenance === 'open-only') {
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ reason: 'maintenance' });
        expect(workspace.methods()).toEqual(['readiness']);
      } else {
        expect(workspace.methods()).toContain('readStudy');
      }
    });
  });
}
