// @vitest-environment node
//
// Researcher interview reads go through the workspace store, whose Durable
// Object client assembles keyset pages.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredInterview } from '@/types';
import { makeStoredInterview } from '../fixtures/models';

const contextMock = vi.hoisted(() => ({ getRequestContext: vi.fn() }));
vi.mock('@/lib/researcherContext', () => contextMock);

import { GET as listGET } from '@/app/api/interviews/route';
import { GET as detailGET } from '@/app/api/interviews/[id]/route';
import { createDurableWorkspaceStore } from '@/lib/storage/durableObject';

type RpcCall = { method: string; input: Record<string, unknown> };
let rpcCalls: RpcCall[] = [];
let handlers: Record<string, (input: Record<string, unknown>) => unknown> = {};

const workspaceStub = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async (input: Record<string, unknown>) => {
      rpcCalls.push({ method: property, input });
      const handler = handlers[property];
      if (!handler) throw new Error(`unscripted RPC ${property}`);
      return handler(input);
    };
  },
});

function workspaceContext() {
  return {
    store: createDurableWorkspaceStore({
      namespace: { getByName: () => workspaceStub },
      workspaceId: 'ws_0123456789abcdef0123456789abcdef',
      jurisdiction: '',
      rateLimitSalt: 'synthetic-rate-limit-salt-0123456789abcdef',
    }),
  };
}

const interviews: StoredInterview[] = [
  makeStoredInterview({ id: 'session-b', studyId: 'study-a', createdAt: 2_000 }),
  makeStoredInterview({ id: 'session-a', studyId: 'study-a', createdAt: 1_000 }),
];

const detail = (id: string, studyId?: string) => detailGET(
  new Request(`http://localhost/api/interviews/${id}${studyId ? `?studyId=${studyId}` : ''}`),
  { params: Promise.resolve({ id }) },
);

beforeEach(() => {
  rpcCalls = [];
  handlers = {};
});

describe('researcher interview reads through the workspace store', () => {
  beforeEach(() => contextMock.getRequestContext.mockResolvedValue({ authorized: true, context: workspaceContext() }));

  it('refuses a request without a researcher session before any read', async () => {
    contextMock.getRequestContext.mockResolvedValue({ authorized: false, context: null, error: 'Unauthorized' });
    expect((await listGET(new Request('http://localhost/api/interviews'))).status).toBe(401);
    expect((await listGET(new Request('http://localhost/api/interviews?studyId=study-a'))).status).toBe(401);
    expect((await detail('session-b', 'study-a')).status).toBe(401);
    expect(rpcCalls).toEqual([]);
  });

  it('assembles every interview from keyset pages, bounded at 1,000', async () => {
    handlers.listInterviews = (input) => {
      const page = input.page as { cursor: string | null };
      return page.cursor === null
        ? { status: 'ok', items: [interviews[0]], nextCursor: 'after-b', count: 2 }
        : { status: 'ok', items: [interviews[1]], nextCursor: null, count: 2 };
    };

    const response = await listGET(new Request('http://localhost/api/interviews'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ interviews });
    expect(rpcCalls.map((call) => call.input)).toEqual([
      expect.objectContaining({ scope: 'all', maximum: 1_000, page: expect.objectContaining({ cursor: null }) }),
      expect.objectContaining({ scope: 'all', maximum: 1_000, page: expect.objectContaining({ cursor: 'after-b' }) }),
    ]);
  });

  it('scopes a study list to that study', async () => {
    handlers.listInterviews = () => ({ status: 'ok', items: interviews, nextCursor: null, count: 2 });

    const response = await listGET(new Request('http://localhost/api/interviews?studyId=study-a'));

    expect(response.status).toBe(200);
    expect(rpcCalls[0].input).toMatchObject({ scope: 'study', studyId: 'study-a', maximum: 1_000 });
  });

  it.each<[string, unknown, number]>([
    ['an over-ceiling collection', { status: 'too-large', count: 1_001, maximum: 1_000 }, 413],
    ['unavailable storage', { status: 'unavailable' }, 503],
    ['a malformed page', { status: 'ok', items: 'not-a-list' }, 503],
  ])('%s is never an empty success', async (_label, page, status) => {
    handlers.listInterviews = () => page;

    const response = await listGET(new Request('http://localhost/api/interviews'));

    expect(response.status).toBe(status);
    expect(await response.json()).not.toHaveProperty('interviews');
  });

  it('reads one interview through the object and keeps the study match', async () => {
    handlers.getInterview = () => ({ status: 'found', interview: interviews[0] });

    const found = await detail('session-b', 'study-a');
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ interview: interviews[0] });
    expect(rpcCalls[0]).toEqual({ method: 'getInterview', input: { interviewId: 'session-b' } });

    expect((await detail('session-b', 'study-other')).status).toBe(404);
    handlers.getInterview = () => ({ status: 'not-found' });
    expect((await detail('session-b')).status).toBe(404);
    handlers.getInterview = () => {
      throw new Error('rpc failed');
    };
    expect((await detail('session-b')).status).toBe(503);
  });
});
