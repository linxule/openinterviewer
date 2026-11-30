// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { WorkspaceStorePort } from '@/lib/storage/types';
import { exportAllInterviewsChecked, isCompleteZipArchive } from '@/services/storageService';

const access = vi.hoisted(() => ({ getRequestContext: vi.fn() }));
vi.mock('@/lib/researcherContext', () => access);
import { GET } from '@/app/api/interviews/export/route';

function answer(studyId = 'study-a'): ExplorationAnswer {
  return {
    id: 'answer-a', studyId, question: 'What challenges the hypothesis?', status: 'complete',
    scope: { studyId, selection: { revisions: [1] }, sources: [{ interviewId: 'interview-a', studyRevision: 1, contentHash: 'a'.repeat(64) }], totalSaved: 1, selectedCount: 1, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 0, sourceFingerprint: 'b'.repeat(64) },
    createdAt: 1, updatedAt: 2, requestFingerprint: 'c'.repeat(64), promptVersion: 1,
    result: { answer: 'A source-bound answer.', findings: [], limitations: ['One interview.'] },
    execution: { provider: 'gemini', requestedModel: 'fixture', model: 'fixture' },
  };
}

const getStudy = vi.fn();
const beginExport = vi.fn();
const readExportPage = vi.fn();
const verifyExportSequence = vi.fn();
const store = { getStudy, beginExport, readExportPage, verifyExportSequence } as unknown as WorkspaceStorePort;
const request = (id = 'study-a') => new Request(`http://localhost/api/interviews/export?studyId=${encodeURIComponent(id)}`);
const interviews = [makeStoredInterview({ id: 'interview-a', studyId: 'study-a', studyRevision: 1,
  collectionConfig: makeStudyConfig({ interviewLanguages: ['fr', 'zh'] }), interviewLanguage: 'fr' })];

beforeEach(() => {
  vi.clearAllMocks();
  getStudy.mockResolvedValue({ status: 'found', study: makeStoredStudy({ id: 'study-a' }) });
  beginExport.mockResolvedValue({ status: 'ok', sequence: 3, count: 1, studyIds: ['study-a'] });
  // The object pages interviews first and the saved notebook last.
  readExportPage.mockImplementation(async ({ cursor }) => cursor === null
    ? { status: 'ok', interviews, aggregates: [], explorations: [], nextCursor: 'notebook' }
    : { status: 'ok', interviews: [], aggregates: [], explorations: [answer()], nextCursor: null });
  verifyExportSequence.mockResolvedValue('unchanged');
  access.getRequestContext.mockResolvedValue({ authorized: true, context: { store } });
});

describe('study-scoped export', () => {
  it('checks the study, then exports only its source records and saved notebook from one scoped snapshot', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(getStudy).toHaveBeenCalledWith('study-a');
    expect(beginExport).toHaveBeenCalledExactlyOnceWith({ maximum: 500, studyId: 'study-a' });
    const archive = await response.blob();
    for (const [input] of readExportPage.mock.calls) expect(input).toMatchObject({ sequence: 3, studyId: 'study-a' });
    expect(verifyExportSequence).toHaveBeenCalledExactlyOnceWith({ sequence: 3, studyId: 'study-a' });
    expect(await isCompleteZipArchive(archive)).toBe(true);
    const zip = await JSZip.loadAsync(await archive.arrayBuffer(), { checkCRC32: true });
    expect(JSON.parse(await zip.file('explorations/study-a/answer-a.json')!.async('string'))).toEqual(answer());
    const records = (await zip.file('analysis/interviews.jsonl')!.async('string')).trim().split('\n').map(line => JSON.parse(line));
    expect(records.map(record => record.study.id)).toEqual(['study-a']);
    expect(records[0].interview).toMatchObject({ language: 'fr' });
    expect(JSON.stringify(Object.keys(zip.files))).not.toContain('study-b');
  });

  it('refuses a request without a researcher session, and a missing study, before any snapshot', async () => {
    access.getRequestContext.mockResolvedValueOnce({ authorized: false, context: null, error: 'Unauthorized' });
    expect((await GET(request())).status).toBe(401);
    expect(getStudy).not.toHaveBeenCalled();
    getStudy.mockResolvedValueOnce({ status: 'not-found' });
    expect((await GET(request())).status).toBe(404);
    getStudy.mockResolvedValueOnce({ status: 'unavailable' });
    expect((await GET(request())).status).toBe(503);
    expect(beginExport).not.toHaveBeenCalled();
    expect(readExportPage).not.toHaveBeenCalled();
  });

  it('refuses oversize studies instead of truncating or recommending a nonexistent selector', async () => {
    beginExport.mockResolvedValue({ status: 'too-large', count: 501, maximum: 500 });
    const response = await GET(request());
    expect(response.status).toBe(413);
    expect((await response.json()).error).toContain('operator backup');
    expect(readExportPage).not.toHaveBeenCalled();
  });

  it('does not produce an apparently complete archive when saved notebook data cannot be read', async () => {
    readExportPage.mockImplementation(async ({ cursor }) => cursor === null
      ? { status: 'ok', interviews, aggregates: [], explorations: [], nextCursor: 'notebook' }
      : { status: 'unavailable' });
    const response = await GET(request());
    expect(response.status).toBe(200);
    await expect(response.blob()).rejects.toThrow();
    expect(verifyExportSequence).not.toHaveBeenCalled();
  });

  it('exports a notebook-only study rather than claiming there is no retained research data', async () => {
    beginExport.mockResolvedValue({ status: 'ok', sequence: 3, count: 0, studyIds: ['study-a'] });
    readExportPage.mockReset()
      .mockResolvedValueOnce({ status: 'ok', interviews: [], aggregates: [], explorations: [answer()], nextCursor: 'next' })
      .mockResolvedValue({ status: 'ok', interviews: [], aggregates: [], explorations: [], nextCursor: null });
    const response = await GET(request());
    expect(response.status).toBe(200);
    const archive = await response.blob();
    expect(await isCompleteZipArchive(archive)).toBe(true);
    const zip = await JSZip.loadAsync(await archive.arrayBuffer());
    expect(zip.file('explorations/study-a/answer-a.json')).not.toBeNull();
    // The archive is written in several passes; every one reads the same scoped snapshot.
    expect(readExportPage).toHaveBeenCalledTimes(6);
    for (const [input] of readExportPage.mock.calls) expect(input.studyId).toBe('study-a');
    expect(verifyExportSequence).toHaveBeenCalledWith({ sequence: 3, studyId: 'study-a' });
  });

  it('uses the checked download route with an encoded study selector', async () => {
    const valid = new JSZip();
    valid.file('summary.csv', 'Header');
    const blob = await valid.generateAsync({ type: 'blob' });
    const fetchMock = vi.fn().mockResolvedValue(new Response(blob));
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect((await exportAllInterviewsChecked('study-a')).status).toBe('ok');
      expect(fetchMock).toHaveBeenCalledWith('/api/interviews/export?studyId=study-a');
    } finally { vi.unstubAllGlobals(); }
  });
});
