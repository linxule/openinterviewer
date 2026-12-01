// GET /api/export/projects/[id] - "Download project": export every study in a
// project as a ZIP archive with a project integrity manifest (default) or as a
// combined Markdown transcripts file (?format=transcripts) with a distinct
// project completion marker. Authorized by actor (`Can read`, `Can edit`, `Owner`).

export const dynamic = 'force-dynamic';

import { noStoreJson } from '@/lib/noStoreJson';
import { isProjectId } from '@/lib/projects/validation';
import {
  createProjectExportZipStream,
  createProjectTranscriptsV2Stream,
  exportContentDisposition,
  logStreamExportError,
  mapExportNonSuccessResponse,
  withExportActor,
  type FoundExportStudy,
} from '@/lib/export/v6';
import { exportChangedResponse } from '@/lib/export/studyTranscriptsSource';
import { TRANSCRIPTS_MARKDOWN_CONTENT_TYPE } from '@/lib/export/transcriptsMarkdown';

const ROUTE = '/api/export/projects/[id]';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return withExportActor(request, ROUTE, async ({ actor, methods }) => {
    const { id: projectId } = await params;
    if (!isProjectId(projectId)) {
      return noStoreJson({ error: 'Invalid project ID.' }, 400);
    }

    const format = new URL(request.url).searchParams.get('format') ?? 'zip';
    if (format !== 'zip' && format !== 'transcripts') {
      return noStoreJson({ error: 'Unsupported project export format.' }, 400);
    }

    const now = Date.now();
    const [projectsReply, studiesReply] = await Promise.all([
      methods.listProjects({ actor }),
      methods.listStudies({ actor, projectId, now }),
    ]);

    if (studiesReply.status !== 'studies') {
      return mapExportNonSuccessResponse(studiesReply, ROUTE, 'Project not found.');
    }
    if (projectsReply.status !== 'projects') {
      return mapExportNonSuccessResponse(projectsReply, ROUTE, 'Project not found.');
    }

    const project = projectsReply.projects.find((candidate) => candidate.id === projectId);
    if (!project || !project.role) {
      return noStoreJson({ error: 'Project not found.' }, 404);
    }

    const studies: FoundExportStudy[] = [];
    for (const summary of studiesReply.studies) {
      const read = await methods.readExportStudy({ actor, studyId: summary.id });
      if (read.status === 'not-found' || read.status === 'changed') {
        return exportChangedResponse();
      }
      if (read.status !== 'found') {
        return mapExportNonSuccessResponse(read, ROUTE, 'Project not found.');
      }
      studies.push(read);
    }

    const prepared = { project, studies };

    if (format === 'transcripts') {
      const body = createProjectTranscriptsV2Stream({
        port: methods,
        actor,
        prepared,
        onError: (error) => logStreamExportError(ROUTE, error),
      });
      return new Response(body, {
        headers: {
          'Content-Type': TRANSCRIPTS_MARKDOWN_CONTENT_TYPE,
          'Content-Disposition': exportContentDisposition(project.name, 'project', projectId, '-transcripts.md'),
          'Cache-Control': 'no-store',
        },
      });
    }

    const body = createProjectExportZipStream({
      port: methods,
      actor,
      prepared,
      onError: (error) => logStreamExportError(ROUTE, error),
    });
    return new Response(body, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': exportContentDisposition(project.name, 'project', projectId, '-export.zip'),
        'Cache-Control': 'no-store',
      },
    });
  });
}
