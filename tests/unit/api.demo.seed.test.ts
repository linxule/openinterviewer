// @vitest-environment node
//
// POST and DELETE /api/demo/seed with real configuration, readiness gate,
// session verification and Durable Object client; only the object behind
// WORKSPACE_STORE is scripted, and it records every RPC. The store outcome
// table for both verbs is in api.studies.cloudflare.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  cookieJar,
  installInvocation,
  scriptedWorkspace,
  stubEnv,
} from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

import { DELETE, POST } from '@/app/api/demo/seed/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { DEMO_INTERVIEWS, DEMO_STORED_STUDY, DEMO_STUDIES } from '@/lib/demoData';
import type { StoredStudy } from '@/types';

const INSTALLATION_ENV = cloudflareEnv({ AI_PROVIDER: undefined, OPERATOR_TOKEN: undefined });

const workspace = scriptedWorkspace();
const { calls: rpcCalls, handlers } = workspace;

beforeEach(async () => {
  stubEnv({ ...INSTALLATION_ENV, AI_PROVIDER: undefined, NODE_ENV: undefined });
  installInvocation(
    { ...INSTALLATION_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
    { kind: 'address', address: '203.0.113.7' },
  );
  workspace.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
  cookieJar.clear();
  cookieJar.set(SESSION_COOKIE_NAME, await createSessionToken());
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('authenticated sample-workspace seed', () => {
  it('keeps every synthetic interview eligible for its study revision', () => {
    expect(DEMO_INTERVIEWS).toHaveLength(3);
    expect(DEMO_INTERVIEWS.every(
      interview => interview.studyRevision === DEMO_STORED_STUDY.revision
    )).toBe(true);
  });

  it('seeds copies of the fixtures on the default provider and keeps its reasoning option', async () => {
    handlers.seedSampleWorkspace = () => ({ status: 'seeded', studiesSeeded: 1, interviewsSeeded: 3 });

    const response = await POST();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: 'Sample workspace data loaded successfully',
      data: { studiesSeeded: 1, interviewsSeeded: 3, aggregateSynthesisAvailable: true },
    });
    // One readiness read, then the one seeding operation: no fixture read first.
    expect(rpcCalls.map((call) => call.method)).toEqual(['readiness', 'seedSampleWorkspace']);
    const input = rpcCalls[1].input as { studies: StoredStudy[]; interviews: Array<{ id: string; studyRevision: number }> };
    expect(input.studies[0]).not.toBe(DEMO_STUDIES[0]);
    expect(input.studies[0].config).not.toBe(DEMO_STUDIES[0].config);
    expect(input.studies[0].config).toMatchObject({ aiProvider: 'gemini', enableReasoning: true });
    expect(input.interviews.map((interview) => interview.id)).toEqual(DEMO_INTERVIEWS.map((interview) => interview.id));
    expect(input.interviews.every((interview) => interview.studyRevision === input.studies[0].revision)).toBe(true);
  });

  it('a seed reply outside the closed outcome union is a storage failure, never success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    handlers.seedSampleWorkspace = () => ({ status: 'seeded-ish', studiesSeeded: 1, interviewsSeeded: 3 });

    const response = await POST();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: 'Workspace storage is temporarily unavailable. Try again before loading sample workspace data.',
      retryable: true,
    });
  });

  it('a clear whose RPC fails is reported as possibly partial (503), never as cleared', async () => {
    handlers.clearSampleWorkspace = () => {
      throw new Error('rpc failed');
    };

    const response = await DELETE();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ retryable: true, reason: 'ambiguous' });
    expect(rpcCalls.map((call) => call.method)).toEqual(['clearSampleWorkspace']);
    expect(rpcCalls[0].input).toMatchObject({
      studyIds: DEMO_STUDIES.map((study) => study.id),
      interviewIds: DEMO_INTERVIEWS.map((interview) => interview.id),
    });
  });

  it.each([
    ['POST', POST],
    ['DELETE', DELETE],
  ] as const)('%s requires an authenticated researcher before any storage call', async (_method, handler) => {
    cookieJar.clear();
    expect((await handler()).status).toBe(401);

    cookieJar.set(SESSION_COOKIE_NAME, 'forged.session.token');
    expect((await handler()).status).toBe(401);
    expect(rpcCalls).toEqual([]);
  });
});
