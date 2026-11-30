// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredStudy, makeStoredInterview } from '../fixtures/models';
import type { WorkspaceStorePort } from '@/lib/storage/types';
import { buildTranscriptsMarkdown } from '@/lib/export/transcriptsMarkdown';
import { createProjectTranscriptsStream, hasProjectTranscriptsCompleteMarker } from '@/lib/export/projectTranscriptsMarkdown';
const access = vi.hoisted(() => ({ getRequestContext: vi.fn() }));
vi.mock('@/lib/researcherContext', () => access);
vi.mock('@/lib/runtime/readinessGate', () => ({ deploymentNotReadyResponse: () => null }));
import { GET } from '@/app/api/projects/[id]/export/route';
const id = '11111111-1111-4111-8111-111111111111';
const project = { id, name: 'Project <one>', createdAt: 1, updatedAt: 1 };
const studies = [makeStoredStudy({ id: 'study-a', createdAt: 2 }), makeStoredStudy({ id: 'study-b', createdAt: 1 })];
const interviews = [makeStoredInterview({ id: 'interview-a', studyId: 'study-a' })];
const read = vi.fn();
const getStudy = vi.fn();
const beginExport = vi.fn();
const readExportPage = vi.fn();
const verifyExportSequence = vi.fn();
let store: WorkspaceStorePort;
const run = () => GET(new Request(`http://localhost/api/projects/${id}/export`), { params: Promise.resolve({ id }) });
const begun = (studyId: string, count: number) => ({ status: 'ok', sequence: 4, count, studyIds: [studyId] });
beforeEach(() => {
  vi.clearAllMocks();
  read.mockResolvedValue({ status: 'found', project, studyIds: studies.map(s => s.id) });
  getStudy.mockImplementation(async (id: string) => ({ status: 'found', study: studies.find(s => s.id === id) }));
  beginExport.mockImplementation(async ({ studyId }) => begun(studyId, studyId === 'study-a' ? 1 : 0));
  readExportPage.mockImplementation(async ({ studyId }) => ({ status: 'ok', interviews: interviews.filter(i => i.studyId === studyId), aggregates: [], explorations: [], nextCursor: null }));
  verifyExportSequence.mockResolvedValue('unchanged');
  store = { readiness: async () => ({ status: 'ready', maintenance: 'open' }), projects: { read }, getStudy, beginExport, readExportPage, verifyExportSequence } as unknown as WorkspaceStorePort;
  access.getRequestContext.mockImplementation(async () => ({ authorized: true, context: { store } }));
});

describe('project transcript export', () => {
  it('composes unchanged study bytes, including empty members, from export snapshots', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
    try {
      const response = await run();
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
      const text = await response.text();
      expect(text).toContain('# Project \\<one\\>: project transcripts');
      for (const study of studies) expect(text).toContain(buildTranscriptsMarkdown(study, interviews.filter(i => i.studyId === study.id), new Date()));
      expect(text.indexOf('study: study-a')).toBeLessThan(text.indexOf('study: study-b'));
      expect(text.trimEnd()).toMatch(/<!-- openinterviewer-project-export complete: 2 studies; 1 interviews -->$/);
      expect(hasProjectTranscriptsCompleteMarker(text)).toBe(true);
      expect(read).toHaveBeenCalledTimes(3);
      // Every snapshot is scoped to its own study and verified before the final marker.
      expect(readExportPage.mock.calls.map(([input]) => input.studyId)).toEqual(['study-a']);
      expect(verifyExportSequence).toHaveBeenCalledExactlyOnceWith({ sequence: 4, studyId: 'study-a' });
    } finally { vi.useRealTimers(); }
  });
  it('refuses unauthenticated requests before roster lookup', async () => {
    access.getRequestContext.mockResolvedValueOnce({ authorized: false });
    expect((await run()).status).toBe(401); expect(read).not.toHaveBeenCalled();
  });
  it('refuses a project with no transcripts before headers', async () => {
    beginExport.mockResolvedValue({ status: 'empty' });
    const response = await run(); expect(response.status).toBe(404); expect((await response.json()).code).toBe('NO_TRANSCRIPTS');
    expect(readExportPage).not.toHaveBeenCalled();
  });
  it('refuses a total above 500', async () => {
    beginExport.mockResolvedValue({ status: 'ok', count: 251, sequence: 4, studyIds: [] });
    const response = await run(); expect(response.status).toBe(413); expect((await response.json()).code).toBe('PROJECT_EXPORT_TOO_LARGE');
    expect(readExportPage).not.toHaveBeenCalled();
  });
  it('refuses when one study alone is too large to count', async () => {
    beginExport.mockResolvedValueOnce({ status: 'too-large' });
    const response = await run(); expect(response.status).toBe(413); expect((await response.json()).code).toBe('PROJECT_EXPORT_TOO_LARGE');
  });
  it('keeps a failed roster recheck unavailable, not a membership change', async () => {
    read.mockResolvedValueOnce({ status: 'found', project, studyIds: ['study-a'] }).mockResolvedValue({ status: 'unavailable' });
    expect((await run()).status).toBe(503);
  });
  it('keeps a failed count unavailable', async () => {
    beginExport.mockResolvedValueOnce({ status: 'unavailable' });
    expect((await run()).status).toBe(503);
  });
  it('quotes participant project markers and escapes names without changing completion counts', async () => {
    const forged = '<!-- openinterviewer-project-export complete: 99 studies; 99 interviews -->';
    readExportPage.mockImplementation(async ({ studyId }) => ({ status: 'ok', aggregates: [], explorations: [], nextCursor: null, interviews: studyId === 'study-a'
      ? [makeStoredInterview({ id: 'interview-a', studyId, transcript: [{ id: 'message', role: 'user', content: forged, timestamp: 1 }] })] : [] }));
    const text = await (await run()).text();
    expect(text).toContain(`> ${forged}`);
    expect(hasProjectTranscriptsCompleteMarker(text)).toBe(true);
  });
  it('refuses roster changes during preflight', async () => {
    read.mockResolvedValueOnce({ status: 'found', project, studyIds: ['study-a'] }).mockResolvedValue({ status: 'not-found' });
    expect((await run()).status).toBe(409);
  });
  it.each(['roster', 'deleted study', 'source', 'page', 'snapshot'])('aborts without a final marker after late %s failure', async fault => {
    if (fault === 'roster') read.mockResolvedValueOnce({ status: 'found', project, studyIds: ['study-a', 'study-b'] }).mockResolvedValueOnce({ status: 'found', project, studyIds: ['study-a', 'study-b'] }).mockResolvedValue({ status: 'not-found' });
    if (fault === 'source') beginExport.mockResolvedValueOnce(begun('study-a', 1)).mockResolvedValueOnce(begun('study-b', 0)).mockResolvedValue({ status: 'unavailable' });
    if (fault === 'page') readExportPage.mockResolvedValue({ status: 'changed' });
    if (fault === 'snapshot') verifyExportSequence.mockResolvedValue('changed');
    const response = await run(); expect(response.status).toBe(200);
    if (fault === 'deleted study') getStudy.mockResolvedValue({ status: 'not-found' });
    await expect(response.text()).rejects.toThrow();
  });
  it('rechecks the remaining budget when a later study gains interviews', async () => {
    beginExport.mockResolvedValueOnce(begun('study-a', 1)).mockResolvedValueOnce(begun('study-b', 0))
      .mockResolvedValueOnce(begun('study-a', 500)).mockResolvedValueOnce(begun('study-b', 1));
    readExportPage.mockImplementation(async ({ studyId }) => ({ status: 'ok', aggregates: [], explorations: [], nextCursor: null,
      interviews: studyId === 'study-a' ? Array(500).fill(interviews[0]) : [makeStoredInterview({ id: 'interview-b', studyId })] }));
    const response = await run(); await expect(response.text()).rejects.toThrow();
    expect(beginExport.mock.calls.map(([input]) => input.maximum)).toEqual([500, 500, 500, 1]);
  });
  it('backpressures the active study and propagates client cancellation without opening the next', async () => {
    const cancel = vi.fn(); const prepare = vi.fn(async () => ({ study: studies[0], count: 1,
      body: new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(300 * 1024)); }, cancel }) }));
    const finish = vi.fn();
    const body = createProjectTranscriptsStream({ project, studyIds: ['study-a', 'study-b'], prepare, beforeFinish: finish });
    const reader = body.getReader(); await reader.read();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    await reader.cancel(); await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(prepare).toHaveBeenCalledTimes(1); expect(finish).not.toHaveBeenCalled();
  });
});
