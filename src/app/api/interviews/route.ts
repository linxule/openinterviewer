// GET /api/interviews - List the workspace's interviews (or filter by studyId)
// Protected: Requires authenticated session.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { mapCollectionLoad } from '@/lib/storeResponses';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';

export async function GET(request: Request) {
  try {
    const studyId = new URL(request.url).searchParams.get('studyId');

    const access = await getRequestContext();
    const denied = workspaceUnavailableResponse(access);
    if (denied) return denied;
    const { authorized, context, error } = access;
    if (!authorized || !context) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    }

    if (studyId) {
      const loaded = await context.store.listInterviews({ scope: 'study', studyId, maximum: 1_000 });
      const mapped = mapCollectionLoad(loaded, {
        unavailable: 'Interview storage is temporarily unavailable.',
        tooLarge: 'This study has too much interview data to list at once.',
      });
      if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });
      return NextResponse.json({ interviews: mapped.items });
    }

    const loaded = await context.store.listInterviews({ scope: 'all', maximum: 1_000 });
    const mapped = mapCollectionLoad(loaded, {
      unavailable: 'Interview storage is temporarily unavailable.',
      tooLarge: 'This interview list is too large to load at once. Narrow it by study.',
    });
    if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });
    return NextResponse.json({ interviews: mapped.items });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/interviews',
      method: 'GET',
      status: 503,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to fetch interviews' },
      { status: 503 }
    );
  }
}
