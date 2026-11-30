// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createDurableWorkspaceStore } from '@/lib/storage/durableObject';

const id = '00000000-0000-4000-8000-000000000001';
const project = { id, name: 'Test', createdAt: 1, updatedAt: 1 };

// The real client over an object whose every RPC answers `reply`.
function durable(reply: unknown) {
  const method = vi.fn().mockResolvedValue(reply);
  const store = createDurableWorkspaceStore({ namespace: { getByName: () => new Proxy({}, { get: () => method }) },
    workspaceId: 'ws_' + 'a'.repeat(32), jurisdiction: '', rateLimitSalt: 'synthetic-salt' });
  return { store: store.projects, method };
}

describe('project storage boundaries', () => {
  it('Durable validates payloads, statuses and requested identities, with safe old-RPC failures', async () => {
    expect(await durable({ status: 'found', project, studyIds: [] }).store.read({ projectId: id })).toMatchObject({ status: 'found' });
    expect(await durable({ status: 'found', project, studyIds: [] }).store.read({ projectId: crypto.randomUUID() })).toEqual({ status: 'unavailable' });
    expect(await durable({ status: 'assigned', studyId: 'other', projectId: id }).store.assignStudy({ studyId: 's', projectId: id })).toEqual({ status: 'ambiguous' });
    const { store, method } = durable(null);
    method.mockRejectedValue(new Error('RPC missing'));
    expect(await store.list()).toEqual({ status: 'unavailable' });
    expect(await store.delete({ projectId: id })).toEqual({ status: 'ambiguous' });
    expect(method).toHaveBeenCalledTimes(2);
  });
});
