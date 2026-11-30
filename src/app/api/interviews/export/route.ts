// GET /api/interviews/export - Export all interviews as ZIP, or with
// ?studyId=…&format=markdown one study's transcripts as a single Markdown file
// (src/lib/export/transcriptsMarkdown.ts).
// Protected: Requires authenticated session
//
// The archive is streamed page by page from an export snapshot of the
// workspace store. A snapshot change before the response starts is 409
// EXPORT_CHANGED, and after it errors the stream so the archive's closing
// records are never written. The platform may still end such a body as a
// clean 200, so the client (storageService.exportAllInterviewsChecked)
// refuses any download without those records.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { mapStudyLoad } from '@/lib/storeResponses';
import type { StoredStudy } from '@/types';
import { logRequestFailure } from '@/lib/requestLog';
import { createInterviewExportStream, ExportSnapshotChangedError } from '@/lib/export/interviewExport';
import { ZipLimitError } from '@/lib/export/zipStream';
import {
  transcriptsContentDisposition,
  TRANSCRIPTS_MARKDOWN_CONTENT_TYPE,
} from '@/lib/export/transcriptsMarkdown';
import type { WorkspaceStorePort } from '@/lib/storage/types';
import { MAX_EXPLORATION_ANSWERS } from '@/lib/exploration/types';
import { prepareStudyTranscriptsSource, exportChangedResponse, exportUnavailableResponse, remainingExportPages, ExportStorageUnavailableError, EXPORT_PAGE_SIZE, EXPORT_PAGE_BYTES } from '@/lib/export/studyTranscriptsSource';

// Interactive export ceiling; larger exports are refused (413), never truncated.
const MAX_EXPORT_INTERVIEWS = 500;
const TOO_LARGE_MESSAGE = 'This export is too large for an interactive download. Export a smaller study set.';
const TOO_LARGE_STUDY_MESSAGE = 'This study is too large for an interactive download. Use an operator backup to retain the complete dataset.';

async function streamExport(store: WorkspaceStorePort, studyId?: string): Promise<Response> {
  const scope = studyId ? { studyId } : {};
  const begun = await store.beginExport({ maximum: MAX_EXPORT_INTERVIEWS, ...scope });
  if (begun.status === 'empty') {
    return NextResponse.json({ error: 'No interviews to export' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  if (begun.status === 'too-large') {
    return NextResponse.json({ error: studyId ? TOO_LARGE_STUDY_MESSAGE : TOO_LARGE_MESSAGE }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
  }
  if (begun.status !== 'ok') return exportUnavailableResponse();

  // The first page is read before any header is sent, so a change or outage
  // this early is still an ordinary retryable response.
  const sequence = begun.sequence;
  const first = await store.readExportPage({ sequence, cursor: null, pageSize: EXPORT_PAGE_SIZE, maxPageBytes: EXPORT_PAGE_BYTES, ...scope });
  if (first.status === 'changed') return exportChangedResponse();
  if (first.status !== 'ok') return exportUnavailableResponse();

  // Every page carries at least one row or aggregate, which bounds the walk.
  const maximumPages = begun.count + begun.studyIds.length + MAX_EXPLORATION_ANSWERS + 1;
  const body = createInterviewExportStream({
    pages: () => remainingExportPages(store, sequence, first, maximumPages, studyId),
    beforeFinish: async () => {
      const verified = await store.verifyExportSequence({ sequence, ...scope });
      if (verified === 'changed') throw new ExportSnapshotChangedError();
      if (verified !== 'unchanged') throw new ExportStorageUnavailableError();
    },
    // Headers are gone: the stream errors (no central directory), and the
    // event carries only the error class (ExportSnapshotChangedError,
    // ExportStorageUnavailableError or ZipLimitError) and an allowlisted reason.
    onError: (error) => {
      const reason = error instanceof ExportStorageUnavailableError
        ? 'unavailable'
        : error instanceof ZipLimitError ? 'too-large' : undefined;
      logRequestFailure({
        event: 'route.failure',
        route: '/api/interviews/export',
        method: 'GET',
        ...(reason ? { reason } : {}),
      }, error);
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename=interviews-export-${Date.now()}.zip`,
      'Cache-Control': 'no-store',
    },
  });
}

// ---------- One study's transcripts as a single Markdown file ----------

function markdownResponse(body: BodyInit, study: StoredStudy): Response {
  return new Response(body, {
    headers: {
      'Content-Type': TRANSCRIPTS_MARKDOWN_CONTENT_TYPE,
      'Content-Disposition': transcriptsContentDisposition(study.config.name, study.id),
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request?: Request) {
  try {
    const searchParams = request ? new URL(request.url).searchParams : null;
    const studyId = searchParams?.get('studyId') ?? null;
    const format = searchParams?.get('format') ?? null;
    if (format !== null && format !== 'zip' && format !== 'markdown') {
      return NextResponse.json({ error: 'Invalid export format' }, { status: 400 });
    }
    if (format === 'markdown' && (studyId === null || !/^[A-Za-z0-9-]{1,128}$/.test(studyId))) {
      return NextResponse.json({ error: 'A Markdown export needs one valid study ID' }, { status: 400 });
    }
    if (studyId !== null && !/^[A-Za-z0-9-]{1,128}$/.test(studyId)) {
      return NextResponse.json({ error: 'Invalid study ID' }, { status: 400 });
    }

    const access = await getRequestContext();
    const denied = workspaceUnavailableResponse(access);
    if (denied) return denied;
    if (!access.authorized || !access.context) {
      return NextResponse.json({ error: access.error || 'Unauthorized' }, { status: 401 });
    }
    const store = access.context.store;

    if (format === 'markdown' && studyId !== null) {
      const source = await prepareStudyTranscriptsSource(store, studyId);
      if (source instanceof Response) return source;
      return markdownResponse(source.body, source.study);
    }
    if (studyId !== null) {
      const study = mapStudyLoad(await store.getStudy(studyId));
      if (!study.ok) return NextResponse.json(study.body, { status: study.status });
      return await streamExport(store, studyId);
    }
    return await streamExport(store);
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/interviews/export',
      method: 'GET',
      status: 503,
    }, error);
    return NextResponse.json(
      { error: 'Failed to export interviews' },
      { status: 503 }
    );
  }
}
