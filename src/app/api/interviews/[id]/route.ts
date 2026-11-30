// GET /api/interviews/[id] - Get single interview
// Protected: Requires authenticated session

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { mapInterviewLoad } from '@/lib/storeResponses';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!id) {
      return NextResponse.json(
        { error: 'Missing interview ID' },
        { status: 400 }
      );
    }

    const studyId = new URL(request.url).searchParams.get('studyId');

    const access = await getRequestContext();
    const denied = workspaceUnavailableResponse(access);
    if (denied) return denied;
    const { authorized, context, error } = access;
    if (!authorized || !context) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    }

    const loaded = await context.store.getInterview(id);
    const mapped = mapInterviewLoad(loaded);
    if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });
    if (studyId && mapped.interview.studyId !== studyId) {
      return NextResponse.json({ error: 'Interview not found' }, { status: 404 });
    }
    return NextResponse.json({ interview: mapped.interview });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/interviews/[id]',
      method: 'GET',
      status: 503,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to fetch interview' },
      { status: 503 }
    );
  }
}
