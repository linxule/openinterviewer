// GET /api/export/studies/[id] - Export a 6.0 study in open formats (ZIP
// archive, combined transcripts Markdown, CSV tables, JSON/JSONL, or a version's
// consent page in one language). Authorized by actor (`Can read`, `Can edit`,
// `Owner`) via WorkspaceMethods.

export const dynamic = 'force-dynamic';

import { isInterviewLanguage } from '@/lib/i18n/languages';
import { noStoreJson } from '@/lib/noStoreJson';
import { isLiveInterviewConfigured } from '@/lib/protocol/slices';
import {
  buildStudyExportContext,
  createStudyExportZipStream,
  createStudySingleExportStream,
  exportContentDisposition,
  logStreamExportError,
  mapExportNonSuccessResponse,
  renderAnalysisProtocolMarkdown,
  renderConsentPageMarkdown,
  renderInterviewProtocolMarkdown,
  withExportActor,
  type ProtocolStudyFormat,
  type SingleStudyFormat,
} from '@/lib/export/v6';
import { TRANSCRIPTS_MARKDOWN_CONTENT_TYPE } from '@/lib/export/transcriptsMarkdown';

const ROUTE = '/api/export/studies/[id]';
const STUDY_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;

const SINGLE_FORMATS: Record<
  SingleStudyFormat | ProtocolStudyFormat,
  { contentType: string; suffix: string }
> = {
  transcripts: { contentType: TRANSCRIPTS_MARKDOWN_CONTENT_TYPE, suffix: '-transcripts.md' },
  'interview-protocol': { contentType: TRANSCRIPTS_MARKDOWN_CONTENT_TYPE, suffix: '-interview-protocol.md' },
  'analysis-protocol': { contentType: TRANSCRIPTS_MARKDOWN_CONTENT_TYPE, suffix: '-analysis-protocol.md' },
  json: { contentType: 'application/json; charset=utf-8', suffix: '-export.json' },
  jsonl: { contentType: 'application/x-ndjson; charset=utf-8', suffix: '-interviews.jsonl' },
  'interviews-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-interviews.csv' },
  'turns-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-turns.csv' },
  'readings-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-readings.csv' },
  'passages-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-passages.csv' },
  'codes-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-codes.csv' },
  'memos-csv': { contentType: 'text/csv; charset=utf-8', suffix: '-memos.csv' },
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return withExportActor(request, ROUTE, async ({ actor, methods }) => {
    const { id: studyId } = await params;
    if (!STUDY_ID_PATTERN.test(studyId)) {
      return noStoreJson({ error: 'Invalid study ID.' }, 400);
    }

    const searchParams = new URL(request.url).searchParams;
    const format = searchParams.get('format') ?? 'zip';

    if (format !== 'zip' && format !== 'consent' && !Object.hasOwn(SINGLE_FORMATS, format)) {
      return noStoreJson({ error: 'Unsupported export format.' }, 400);
    }

    let consentVersion: number | null = null;
    let consentLanguage: string | null = null;
    let protocolVersion: number | null = null;
    if (format === 'consent') {
      const versionRaw = searchParams.get('version');
      consentLanguage = searchParams.get('language');
      const parsedVersion = versionRaw !== null && /^\d+$/.test(versionRaw) ? Number(versionRaw) : NaN;
      if (!Number.isSafeInteger(parsedVersion) || parsedVersion < 1 || !isInterviewLanguage(consentLanguage)) {
        return noStoreJson({ error: 'Consent page export requires a valid version and language.' }, 400);
      }
      consentVersion = parsedVersion;
    } else if (format === 'interview-protocol' || format === 'analysis-protocol') {
      const versionRaw = searchParams.get('version');
      if (versionRaw !== null) {
        const parsedVersion = /^\d+$/.test(versionRaw) ? Number(versionRaw) : NaN;
        if (!Number.isSafeInteger(parsedVersion) || parsedVersion < 1) {
          return noStoreJson({ error: 'Protocol export version must be a positive integer.' }, 400);
        }
        protocolVersion = parsedVersion;
      }
    }

    const onlyVersion = consentVersion ?? protocolVersion;
    const found = await methods.readExportStudy({
      actor,
      studyId,
      ...(onlyVersion !== null ? { onlyRevisions: [onlyVersion] } : {}),
    });
    if (found.status !== 'found') {
      return mapExportNonSuccessResponse(found, ROUTE, 'Study not found.');
    }

    const ctx = buildStudyExportContext(found);
    const currentRev = ctx.revisionsByNumber.get(found.study.revision) ?? found.revisions.at(-1);
    const studyName = currentRev?.protocol.name ?? studyId;

    if (format === 'consent') {
      const revision = ctx.revisionsByNumber.get(consentVersion!);
      if (!revision || !isInterviewLanguage(consentLanguage) || !revision.protocol.languages.includes(consentLanguage)) {
        return noStoreJson({ error: 'Requested consent version or language was not found.' }, 404);
      }
      const markdown = renderConsentPageMarkdown(revision, consentLanguage, ctx.peopleById);
      return new Response(markdown, {
        headers: {
          'Content-Type': TRANSCRIPTS_MARKDOWN_CONTENT_TYPE,
          'Content-Disposition': exportContentDisposition(
            studyName,
            'study',
            studyId,
            `-consent-v${revision.revision}-${consentLanguage}.md`,
          ),
          'Cache-Control': 'no-store',
        },
      });
    }

    if (format === 'interview-protocol' || format === 'analysis-protocol') {
      const targetVersion = protocolVersion ?? found.study.revision;
      const revision = ctx.revisionsByNumber.get(targetVersion);
      if (!revision) {
        return noStoreJson({ error: 'Requested protocol version was not found.' }, 404);
      }
      const spec = SINGLE_FORMATS[format];
      if (format === 'analysis-protocol') {
        return new Response(renderAnalysisProtocolMarkdown(revision, ctx.peopleById), {
          headers: {
            'Content-Type': spec.contentType,
            'Content-Disposition': exportContentDisposition(studyName, 'study', studyId, spec.suffix),
            'Cache-Control': 'no-store',
          },
        });
      }
      if (
        found.study.collecting === 'open'
        || isLiveInterviewConfigured(revision.protocol)
        || found.interviewCount === 0
      ) {
        return new Response(
          renderInterviewProtocolMarkdown(revision, ctx.peopleById, {
            liveCollectionUsed: found.study.collecting === 'open',
          }),
          {
            headers: {
              'Content-Type': spec.contentType,
              'Content-Disposition': exportContentDisposition(studyName, 'study', studyId, spec.suffix),
              'Cache-Control': 'no-store',
            },
          },
        );
      }
      const body = createStudySingleExportStream({
        port: methods,
        actor,
        found,
        format,
        version: revision.revision,
        onError: (error) => logStreamExportError(ROUTE, error),
      });
      return new Response(body, {
        headers: {
          'Content-Type': spec.contentType,
          'Content-Disposition': exportContentDisposition(studyName, 'study', studyId, spec.suffix),
          'Cache-Control': 'no-store',
        },
      });
    }

    if (format === 'zip') {
      const body = createStudyExportZipStream({
        port: methods,
        actor,
        found,
        onError: (error) => logStreamExportError(ROUTE, error),
      });
      return new Response(body, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': exportContentDisposition(studyName, 'study', studyId, '-export.zip'),
          'Cache-Control': 'no-store',
        },
      });
    }

    const spec = SINGLE_FORMATS[format as SingleStudyFormat];
    const body = createStudySingleExportStream({
      port: methods,
      actor,
      found,
      format: format as SingleStudyFormat,
      onError: (error) => logStreamExportError(ROUTE, error),
    });
    return new Response(body, {
      headers: {
        'Content-Type': spec.contentType,
        'Content-Disposition': exportContentDisposition(studyName, 'study', studyId, spec.suffix),
        'Cache-Control': 'no-store',
      },
    });
  });
}
