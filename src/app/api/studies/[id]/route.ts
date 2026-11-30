// GET /api/studies/[id] - Get study details
// PUT /api/studies/[id] - Update study config (soft lock: warns if has interviews)
// DELETE /api/studies/[id] - Delete empty study, or explicitly confirmed study data
// Protected: Requires authenticated session

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import {
  mapReadinessHold,
  mapStudyLoad,
  RESEARCHER_MUTATION_STATES,
} from '@/lib/storeResponses';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import {
  readStudyMutationBody,
  validateStudyConfigUpdate,
} from '@/lib/studyConfigValidation';
import { missingProviderCredential } from '@/lib/providerAvailability';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import type { WorkspaceHoldReason, WorkspaceStorePort } from '@/lib/storage/types';
import { jsonObjectFrom, readBoundedBytes } from '@/lib/requestBody';
import { studyConfigsEqual } from '@/lib/studyConfigEquality';

const ROUTE = '/api/studies/[id]';

// Ids outside this shape are refused before the store is asked to delete.
const DELETABLE_STUDY_ID = /^[A-Za-z0-9-]{1,128}$/;

type StudyDeleteConfirmation = { deleteInterviews: true; expectedRevision: number };

async function readDeleteConfirmation(request: Request, studyId: string): Promise<
  { ok: true; confirmation?: StudyDeleteConfirmation } | { ok: false; response: NextResponse }
> {
  // A DELETE without a body deletes an empty study only. A body, even {},
  // must explicitly identify the destructive operation and its subject.
  // No bytes is no body: a bodyless DELETE arrives with an empty stream
  // rather than a null body.
  if (request.body === null) return { ok: true };
  const raw = await readBoundedBytes(request, 1024);
  if (raw.ok && raw.bytes.byteLength === 0) return { ok: true };
  const parsed = raw.ok ? jsonObjectFrom(raw.bytes) : null;
  if (!parsed) {
    const tooLarge = !raw.ok && raw.status === 413;
    return { ok: false, response: NextResponse.json({ error: tooLarge ? 'Deletion confirmation is too large.' : 'Invalid deletion confirmation.' }, { status: tooLarge ? 413 : 400 }) };
  }
  const body = parsed;
  if (Object.keys(body).some(key => !['deleteInterviews', 'confirmStudyId', 'expectedRevision'].includes(key))
    || body.deleteInterviews !== true || body.confirmStudyId !== studyId
    || !Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 1) {
    return { ok: false, response: NextResponse.json({ error: 'Confirm permanent deletion with this study ID and its current revision.' }, { status: 400 }) };
  }
  return { ok: true, confirmation: { deleteInterviews: true, expectedRevision: body.expectedRevision as number } };
}

// GET /api/studies/[id] - Get single study
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const gated = await getRequestContext();
    const denied = workspaceUnavailableResponse(gated);
    if (denied) return denied;
    if (!gated.authorized || !gated.context) {
      return NextResponse.json({ error: gated.error || 'Unauthorized' }, { status: 401 });
    }

    const loaded = await gated.context.store.getStudy(id);
    const mapped = mapStudyLoad(loaded);
    if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });
    return NextResponse.json({ study: mapped.study });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/studies/[id]',
      method: 'GET',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to fetch study' },
      { status: 500 }
    );
  }
}

// PUT /api/studies/[id] - Update study config
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return notReady;

    const { id } = await params;
    const parsedBody = await readStudyMutationBody(request, 'update');
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const { config, confirmed, linksEnabled, expectedRevision } = parsedBody.body;
    const isLinkOnlyUpdate = typeof linksEnabled === 'boolean' && config === undefined;

    const gated = await getRequestContext();
    const denied = workspaceUnavailableResponse(gated);
    if (denied) return denied;
    if (!gated.authorized || !gated.context) {
      return NextResponse.json({ error: gated.error || 'Unauthorized' }, { status: 401 });
    }
    const context = gated.context;
    const store = context.store;

    const unready = await storeNotWritable(store);
    if (unready) return unready;

    const loaded = await store.getStudy(id);
    if (loaded.status === 'unavailable') {
      // An unreadable study answers 500 here, like any other update failure.
      return updateFailure(request, new Error('Study storage is temporarily unavailable'));
    }
    if (loaded.status !== 'found') {
      return NextResponse.json(
        { error: 'Study not found' },
        { status: 404 }
      );
    }
    const study = loaded.study;
    if (expectedRevision !== undefined && expectedRevision !== study.revision) {
      return NextResponse.json({ error: 'The study changed since you loaded it. Reload and review the current settings before saving.' }, { status: 409 });
    }

    // Revocation/restoration is deliberately independent from editable study
    // content and remains available after the first interview.
    if (isLinkOnlyUpdate) {
      const update = await store.setStudyLinksEnabled({ studyId: id, enabled: linksEnabled, now: Date.now() });
      if (update.status === 'not-found') {
        return NextResponse.json({ error: 'Study not found' }, { status: 404 });
      }
      if (update.status === 'held') return heldResponse(update.reason);
      if (update.status !== 'updated') {
        return NextResponse.json({ error: 'Failed to update participant links' }, { status: 503 });
      }
      return NextResponse.json({ study: update.study, message: 'Participant link status updated' });
    }

    if (!config) {
      return NextResponse.json(
        { error: 'Missing required field: config' },
        { status: 400 }
      );
    }

    const validatedConfig = validateStudyConfigUpdate({
      ...study.config,
      id: study.id,
      createdAt: study.createdAt,
    }, config, linksEnabled);
    if (!validatedConfig.ok) {
      return NextResponse.json({ error: validatedConfig.error }, { status: 400 });
    }
    const updatedConfig = validatedConfig.config;
    let missingProvider;
    try {
      missingProvider = missingProviderCredential(context, updatedConfig);
    } catch {
      return NextResponse.json({ error: 'The selected AI provider is invalid.' }, { status: 400 });
    }
    if (missingProvider) {
      return NextResponse.json({
        error: 'Connect a key for the selected AI provider before updating this study.',
        code: 'PROVIDER_NOT_CONFIGURED',
        provider: missingProvider,
      }, { status: 409 });
    }

    // Soft lock: warn if study has interviews, allow if user confirms.
    if (study.interviewCount > 0 && !confirmed && !studyConfigsEqual(study.config, updatedConfig)) {
      return NextResponse.json({
        warning: `Saving these changes advances the collection revision, invalidates current participant links and sessions, and retains ${study.interviewCount} earlier interview(s) as a historical dataset. Select those interviews explicitly for later analysis.`,
        requiresConfirmation: true,
        interviewCount: study.interviewCount
      }, { status: 409 });
    }

    const update = await store.replaceStudyConfig({
      studyId: id,
      expectedRevision: study.revision,
      config: updatedConfig,
      now: Date.now(),
    });
    if (update.status === 'held') return heldResponse(update.reason);
    if (update.status === 'conflict') {
      return NextResponse.json(
        { error: 'The study changed while you were editing it. Reload and try again.' },
        { status: 409 }
      );
    }
    if (update.status === 'not-found') {
      return NextResponse.json({ error: 'Study not found' }, { status: 404 });
    }
    if (update.status !== 'updated') {
      return NextResponse.json({ error: 'Failed to update study' }, { status: 503 });
    }

    return NextResponse.json({
      study: update.study,
      message: 'Study updated successfully'
    });
  } catch (error) {
    return updateFailure(request, error);
  }
}

function updateFailure(request: Request, error: unknown) {
  logRequestFailure({
    event: 'route.failure',
    route: ROUTE,
    method: 'PUT',
    status: 500,
    requestId: createRequestId(request.headers.get('x-request-id')),
  }, error);
  return NextResponse.json(
    { error: 'Failed to update study' },
    { status: 500 }
  );
}

function heldResponse(reason: WorkspaceHoldReason) {
  return workspaceHeldResponse({ route: ROUTE, reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
}

/**
 * PUT/DELETE storage precheck: a workspace that cannot answer is temporarily
 * unreachable (retryable), and research mutations are refused outside the
 * open maintenance state before any validation work.
 */
async function storeNotWritable(store: WorkspaceStorePort) {
  const readiness = await store.readiness();
  if (readiness.status === 'unavailable') {
    return NextResponse.json(
      { error: 'Study storage is temporarily unavailable.', retryable: true },
      { status: 503 }
    );
  }
  return mapReadinessHold(readiness, RESEARCHER_MUTATION_STATES, ROUTE);
}

// DELETE /api/studies/[id] - Delete study
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return notReady;

    const { id } = await params;

    const parsed = await readDeleteConfirmation(request, id);
    if (!parsed.ok) return parsed.response;
    const confirmation = parsed.confirmation;

    const access = await getRequestContext();
    const denied = workspaceUnavailableResponse(access);
    if (denied) return denied;
    if (!access.authorized || !access.context) {
      return NextResponse.json({ error: access.error || 'Unauthorized' }, { status: 401 });
    }
    const store = access.context.store;

    const unready = await storeNotWritable(store);
    if (unready) return unready;
    if (!DELETABLE_STUDY_ID.test(id)) {
      return NextResponse.json({ error: 'Invalid study operation.' }, { status: 503 });
    }

    // One atomic store call: there is no preliminary read to race with.
    const result = await store.deleteStudy({ studyId: id, now: Date.now(), ...confirmation });
    if (result.status === 'held') return heldResponse(result.reason);
    if (result.status === 'ambiguous') {
      return NextResponse.json({ retryable: true, reason: 'ambiguous' }, { status: 503 });
    }
    if (!result.success) {
      if (result.status === 'conflict') {
        return NextResponse.json(
          { error: result.error || 'Failed to delete study' },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: result.error || 'Failed to delete study', retryable: true, reason: 'unavailable' },
        { status: 503 }
      );
    }
    return NextResponse.json({
      success: true,
      message: 'Study deleted successfully'
    });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/studies/[id]',
      method: 'DELETE',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to delete study' },
      { status: 500 }
    );
  }
}
