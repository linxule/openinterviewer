// POST & GET /api/studies/[id]/stimuli - bounded HTML prototype storage for a
// study outside the 512 KiB protocol JSON limit. Never logs HTML bodies.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { utf8Bytes } from '@/lib/byteSize';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { noStoreJson } from '@/lib/noStoreJson';
import { MAX_STIMULUS_HTML_BYTES } from '@/lib/protocol/types';
import {
  BODY_TOO_LARGE_ERROR,
  declaresMoreThan,
  readBoundedBytes,
  readBoundedJsonObject,
  requestMediaType,
} from '@/lib/requestBody';
import { createRequestId, logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import { hasLoneSurrogate, STIMULUS_ID } from '@/lib/stimulus/bridge';
import { linkStorageFailureResponse } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/stimuli';
/** Admits a 1 MiB HTML document wrapped in JSON (`{ html }`) with JSON escaping overhead. */
export const MAX_STIMULUS_UPLOAD_BODY_BYTES = 1_250_000;

function studyIdOf(request: Request, params?: { id: string }): string {
  return params?.id ?? new URL(request.url).pathname.split('/')[3] ?? '';
}

function checkMutationHeaders(request: Request): NextResponse | null {
  const origin = request.headers.get('origin');
  const expectedOrigin = currentWorkerInvocation()?.requestOrigin ?? new URL(request.url).origin;
  if (origin !== null && origin !== expectedOrigin) {
    return noStoreJson({ status: 'forbidden', error: 'Cross-origin request refused.' }, 403);
  }
  const mediaType = requestMediaType(request);
  if (mediaType !== 'application/json' && mediaType !== 'text/html') {
    return noStoreJson({ status: 'invalid', error: 'Content-Type must be application/json or text/html.' }, 415);
  }
  return null;
}

async function resolveCaller(request: Request, method: 'GET' | 'POST') {
  const env = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
  const auth = await resolveResearcherActor(request, env);
  if (auth.status === 'unauthenticated') {
    return { ok: false as const, response: noStoreJson({ status: 'signed-out', error: 'Unauthorized' }, 401) };
  }
  if (auth.status === 'service-token') {
    return { ok: false as const, response: noStoreJson({ status: 'forbidden', error: 'Forbidden' }, 403) };
  }
  if (auth.status === 'sign-in-not-configured') {
    logRequestEvent({ event: 'admission.identity', route: ROUTE, status: 503, reason: 'not-configured' });
    return { ok: false as const, response: noStoreJson({ status: 'unavailable', retryable: false }, 503) };
  }
  if (method === 'POST') {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return { ok: false as const, response: notReady };
  }
  try {
    const methods = createDurableWorkspaceMethods(durableWorkspaceSettings());
    return { ok: true as const, actor: auth.actor, methods };
  } catch (error) {
    if (error instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure({ event: 'workspace.store', route: ROUTE, method, status: 503, reason: error.reason }, error);
      return { ok: false as const, response: noStoreJson({ status: 'unavailable', retryable: false }, 503) };
    }
    throw error;
  }
}

function storeFailureOrReply(reply: { status: string }): NextResponse | null {
  if (reply.status === 'held') {
    const held = reply as Extract<Awaited<ReturnType<WorkspaceMethods['putStudyStimulus']>>, { status: 'held' }>;
    return workspaceHeldResponse({
      route: ROUTE,
      reason: held.reason,
      ...RESEARCHER_WORKSPACE_HELD_COPY,
      body: { status: 'held' },
    });
  }
  const storageFailure = linkStorageFailureResponse(
    reply,
    'researcher',
    { status: reply.status },
    { 'Cache-Control': 'no-store' },
  );
  if (storageFailure) return storageFailure;
  if (reply.status === 'forbidden') return noStoreJson({ status: 'forbidden', error: 'You cannot access this study.' }, 403);
  if (reply.status === 'not-found') return noStoreJson({ status: 'not-found', error: 'Not found.' }, 404);
  if (reply.status === 'invalid') return noStoreJson({ status: 'invalid', error: 'This HTML prototype is not valid.' }, 400);
  return null;
}

async function handleStimulusRoute(
  request: Request,
  method: 'GET' | 'POST',
  failureError: string,
  run: () => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    return await run();
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method,
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ status: 'unavailable', error: failureError }, 500);
  }
}

export function POST(
  request: Request,
  context?: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return handleStimulusRoute(request, 'POST', 'Failed to store HTML prototype.', async () => {
    const headerRefusal = checkMutationHeaders(request);
    if (headerRefusal) return headerRefusal;
    if (declaresMoreThan(request, MAX_STIMULUS_UPLOAD_BODY_BYTES)) {
      return noStoreJson({ status: 'too-large', error: BODY_TOO_LARGE_ERROR }, 413);
    }

    const caller = await resolveCaller(request, 'POST');
    if (!caller.ok) return caller.response;

    const mediaType = requestMediaType(request);
    let html: string;
    if (mediaType === 'text/html') {
      const raw = await readBoundedBytes(request, MAX_STIMULUS_HTML_BYTES);
      if (!raw.ok) {
        return raw.status === 413
          ? noStoreJson({ status: 'too-large', error: 'HTML prototype exceeds 1 MiB.' }, 413)
          : noStoreJson({ status: 'invalid', error: 'Invalid HTML upload.' }, 400);
      }
      html = new TextDecoder().decode(raw.bytes);
    } else {
      const parsed = await readBoundedJsonObject(request, MAX_STIMULUS_UPLOAD_BODY_BYTES);
      if (!parsed.ok) {
        return parsed.status === 413
          ? noStoreJson({ status: 'too-large', error: BODY_TOO_LARGE_ERROR }, 413)
          : noStoreJson({ status: 'invalid', error: 'Invalid request body.' }, 400);
      }
      if (typeof parsed.value.html !== 'string') {
        return noStoreJson({ status: 'invalid', error: 'Expected an html string.' }, 400);
      }
      html = parsed.value.html;
    }

    if (html.trim() === '' || hasLoneSurrogate(html)) {
      return noStoreJson({ status: 'invalid', error: 'HTML prototype must not be empty.' }, 400);
    }
    if (utf8Bytes(html) > MAX_STIMULUS_HTML_BYTES) {
      return noStoreJson({ status: 'too-large', error: 'HTML prototype exceeds 1 MiB.' }, 413);
    }

    const studyId = studyIdOf(request, await context?.params);
    const reply = await caller.methods.putStudyStimulus({
      actor: caller.actor,
      studyId,
      html,
      now: Date.now(),
    });
    if (reply.status === 'too-large') {
      return noStoreJson({ status: 'too-large', error: 'HTML prototype exceeds 1 MiB.' }, 413);
    }
    const mapped = storeFailureOrReply(reply);
    if (mapped) return mapped;
    return noStoreJson(reply, 200);
  });
}

export function GET(
  request: Request,
  context?: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return handleStimulusRoute(request, 'GET', 'Failed to read HTML prototype.', async () => {
    const caller = await resolveCaller(request, 'GET');
    if (!caller.ok) return caller.response;

    const stimulusId = new URL(request.url).searchParams.get('id') ?? '';
    if (!STIMULUS_ID.test(stimulusId)) {
      return noStoreJson({ status: 'invalid', error: 'Invalid stimulus id.' }, 400);
    }

    const studyId = studyIdOf(request, await context?.params);
    const reply = await caller.methods.readStudyStimulus({
      actor: caller.actor,
      studyId,
      stimulusId,
    });
    const mapped = storeFailureOrReply(reply);
    if (mapped) return mapped;
    return noStoreJson(reply, 200);
  });
}
