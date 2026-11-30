import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteStudy,
  exportAllInterviews,
  getAllStudies,
  ResearcherStorageUnavailableError,
  saveStudy,
} from '@/services/storageService';
import { makeStudyConfig } from '../fixtures/models';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('study operation client contract', () => {
  it('forwards populated deletion confirmation, retaining a body-free empty-only legacy request', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await deleteStudy('study-a');
    expect(fetchMock.mock.calls[0]).toEqual(['/api/studies/study-a', { method: 'DELETE' }]);
    const confirmation = { deleteInterviews: true as const, confirmStudyId: 'study-a', expectedRevision: 3 };
    await deleteStudy('study-a', confirmation);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(confirmation);
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('forwards the revision actually reviewed with a configuration edit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'The study changed.' }), { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    await saveStudy({ config: makeStudyConfig(), updateStudyId: 'study-a', expectedRevision: 3, confirmed: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ expectedRevision: 3, confirmed: true });
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('Idempotency-Key');
  });

  it('types 503 study list and export outcomes without inventing empty success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      error: 'Study storage is temporarily unavailable.',
      retryable: true,
    }), { status: 503, headers: { 'Content-Type': 'application/json' } }))));

    await expect(getAllStudies()).resolves.toMatchObject({
      studies: [],
      warning: 'Study storage is temporarily unavailable.',
      outcome: { status: 'unavailable', retryable: true },
    });
    await expect(exportAllInterviews()).rejects.toBeInstanceOf(ResearcherStorageUnavailableError);
  });
});
