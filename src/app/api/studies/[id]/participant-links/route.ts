// Researcher-only opaque participant-link management for one canonical study.
// GET returns metadata only; DELETE revokes one hashed link ID atomically.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { getRequestContext, type ResearcherContext } from '@/lib/researcherContext';
import { linkStorageFailure, mapStudyLoad } from '@/lib/storeResponses';
import { researcherHeldCopy, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';

const STUDY_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;
const LINK_ID_PATTERN = /^[a-f0-9]{64}$/;
const MAX_DELETE_BODY_BYTES = 4_096;
const MAX_LISTED_LINKS = 1_000;
const ROUTE = '/api/studies/[id]/participant-links';

type StudyLinkAccess =
  | { ok: true; studyId: string; context: ResearcherContext }
  | { ok: false; response: NextResponse };

function serviceUnavailable(): NextResponse {
  return NextResponse.json(
    { error: 'Participant link service is temporarily unavailable', retryable: true },
    { status: 503, headers: { 'Cache-Control': 'no-store' } }
  );
}

// A link store result that could not be established is a retryable 503.
function linkStorageFailureResponse(result: { status: string }): NextResponse | null {
  const failure = linkStorageFailure(result, 'researcher');
  if (!failure) return null;
  return NextResponse.json(
    { error: failure.error, retryable: failure.retryable },
    { status: failure.statusCode },
  );
}

async function authorizeStudyLinkAccess(studyId: string): Promise<StudyLinkAccess> {
  if (!STUDY_ID_PATTERN.test(studyId)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid study ID' }, { status: 400 }),
    };
  }

  const gated = await getRequestContext();
  const denied = workspaceUnavailableResponse(gated);
  if (denied) return { ok: false, response: denied };
  if (!gated.authorized || !gated.context) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: gated.error || 'Unauthorized',
          retryable: gated.retryable,
          ...(gated.reason ? { reason: gated.reason } : {}),
        },
        { status: gated.statusCode ?? 401 },
      ),
    };
  }

  // The canonical study record must exist. A link index alone is never
  // authority to inspect or mutate a study's links.
  const loaded = await gated.context.store.getStudy(studyId);
  const mapped = mapStudyLoad(loaded);
  if (!mapped.ok) {
    return { ok: false, response: NextResponse.json(mapped.body, { status: mapped.status }) };
  }

  return { ok: true, studyId, context: gated.context };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  void request;
  try {
    const { id } = await params;
    const access = await authorizeStudyLinkAccess(id);
    if (!access.ok) return access.response;

    const result = await access.context.store.listParticipantLinks({
      studyId: access.studyId,
      maximum: MAX_LISTED_LINKS,
      now: Date.now(),
    });
    const denied = linkStorageFailureResponse(result);
    if (denied) return denied;
    if (result.status !== 'ok') return serviceUnavailable();

    return NextResponse.json(
      { links: result.links, truncated: result.truncated },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    logRequestFailure({ event: 'route.failure', route: ROUTE, method: 'GET', status: 503 }, error);
    return serviceUnavailable();
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const notReady = deploymentNotReadyResponse(ROUTE);
  if (notReady) return notReady;
  try {
    const { id } = await params;
    const access = await authorizeStudyLinkAccess(id);
    if (!access.ok) return access.response;

    const parsed = await readBoundedJsonObject(request, MAX_DELETE_BODY_BYTES);
    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.status === 413 ? 'Request body is too large' : 'Invalid request body' },
        { status: parsed.status }
      );
    }
    const linkId = parsed.value.linkId;
    if (typeof linkId !== 'string' || !LINK_ID_PATTERN.test(linkId)) {
      return NextResponse.json({ error: 'Invalid participant link ID' }, { status: 400 });
    }

    const result = await access.context.store.revokeParticipantLink({
      studyId: access.studyId,
      linkId,
      now: Date.now(),
    });
    const denied = linkStorageFailureResponse(result);
    if (denied) return denied;
    if (result.status === 'held') {
      return workspaceHeldResponse({
        route: ROUTE,
        reason: result.reason,
        ...researcherHeldCopy('Participant links cannot be revoked'),
      });
    }
    if (result.status === 'not-found') {
      return NextResponse.json({ error: 'Participant link not found' }, { status: 404 });
    }
    if (result.status === 'owner-conflict') {
      return NextResponse.json({ error: 'Participant link ownership does not match this account' }, { status: 403 });
    }
    if (result.status !== 'revoked' && result.status !== 'already-revoked') return serviceUnavailable();

    return NextResponse.json({
      link: {
        id: linkId,
        revoked: true,
        ...(result.status === 'revoked' ? { revokedAt: result.revokedAt } : {}),
      },
    });
  } catch (error) {
    logRequestFailure({ event: 'route.failure', route: ROUTE, method: 'DELETE', status: 503 }, error);
    return serviceUnavailable();
  }
}
