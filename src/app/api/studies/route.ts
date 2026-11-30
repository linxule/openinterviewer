// GET /api/studies - List all studies
// POST /api/studies - Create new study
// Protected: Requires authenticated session

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import { mapCollectionLoad, mapReadReadinessHold } from '@/lib/storeResponses';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import {
  readStudyMutationBody,
  validateStudyConfigForCreate,
} from '@/lib/studyConfigValidation';
import type { StudyConfig } from '@/types';
import { missingProviderCredential } from '@/lib/providerAvailability';
import {
  createFingerprint,
  hashCreateIdempotencyKey,
  mintCreateStudy,
  parseIdempotencyKey,
} from '@/lib/studyCreate';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import type { StudyListView, WorkspaceStorePort } from '@/lib/storage/types';

const COLLECTION_MESSAGES = {
  unavailable: 'Study storage is temporarily unavailable.',
  tooLarge: 'This study list is too large to load at once.',
};

/**
 * `?view=summary` lists study list items; no `view` (or `view=full`) returns
 * whole stored studies.
 */
function studyListView(request: Request): StudyListView | null {
  const views = new URL(request.url).searchParams.getAll('view');
  if (views.length === 0) return 'full';
  return views.length === 1 && (views[0] === 'full' || views[0] === 'summary') ? views[0] : null;
}

// GET /api/studies - List all saved studies
export async function GET(request: Request) {
  try {
    const view = studyListView(request);
    if (!view) {
      return NextResponse.json({ error: 'view must be summary or full.' }, { status: 400 });
    }

    const access = await getRequestContext();
    const unavailable = workspaceUnavailableResponse(access);
    if (unavailable) return unavailable;
    const { authorized, context, error } = access;
    if (!authorized || !context) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: 401 });
    }

    const store = context.store;
    const readiness = await store.readiness();
    // A workspace that cannot answer is never an empty success.
    if (readiness.status === 'unavailable') {
      return NextResponse.json(
        { error: COLLECTION_MESSAGES.unavailable, retryable: true },
        { status: 503 },
      );
    }
    // Reads continue in every maintenance state and under a recovery-epoch
    // hold (an operator inspects a restored workspace before activation).
    const held = mapReadReadinessHold(readiness, '/api/studies');
    if (held) return held;

    const loaded = await store.listStudies(1_000, { view });
    const mapped = mapCollectionLoad(loaded, COLLECTION_MESSAGES);
    if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });
    return NextResponse.json({ studies: mapped.items });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/studies',
      method: 'GET',
      status: 500,
    }, error);
    return NextResponse.json(
      { error: 'Failed to fetch studies' },
      { status: 500 }
    );
  }
}

// POST /api/studies - Create new study
export async function POST(request: Request) {
  try {
    const notReady = deploymentNotReadyResponse('/api/studies');
    if (notReady) return notReady;

    const access = await getRequestContext();
    const unavailable = workspaceUnavailableResponse(access);
    if (unavailable) return unavailable;
    if (!access.authorized || !access.context) {
      return NextResponse.json({ error: access.error || 'Unauthorized' }, { status: 401 });
    }
    const context = access.context;

    const parsedBody = await readStudyMutationBody(request, 'create');
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    const validatedConfig = validateStudyConfigForCreate(parsedBody.body.config, {
      id: '00000000-0000-4000-8000-000000000001',
      createdAt: 1,
    });
    if (!validatedConfig.ok) {
      return NextResponse.json({ error: validatedConfig.error }, { status: 400 });
    }
    const serverConfig = validatedConfig.config;

    let missingProvider;
    try {
      missingProvider = missingProviderCredential(context, serverConfig);
    } catch {
      return NextResponse.json({ error: 'The selected AI provider is invalid.' }, { status: 400 });
    }
    if (missingProvider) {
      return NextResponse.json({
        error: 'Connect a key for the selected AI provider before saving this study.',
        code: 'PROVIDER_NOT_CONFIGURED',
        provider: missingProvider,
      }, { status: 409 });
    }

    const idempotencyKey = parseIdempotencyKey(request.headers.get('Idempotency-Key'));
    if (!idempotencyKey) {
      return NextResponse.json({ error: 'Idempotency-Key header must be a UUID.' }, { status: 400 });
    }

    return await createStudy(context.store, serverConfig, idempotencyKey);
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/studies',
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to create study' },
      { status: 500 }
    );
  }
}

/**
 * The study is minted here, outside any retried store transaction; the store
 * owns the idempotency receipt, the atomic create and the created transition.
 * A replayed key returns the originally minted study.
 */
async function createStudy(
  store: WorkspaceStorePort,
  config: StudyConfig,
  idempotencyKey: string,
) {
  const created = await store.createStudy({
    idempotencyKeyDigest: hashCreateIdempotencyKey(idempotencyKey),
    fingerprint: createFingerprint(config),
    candidate: mintCreateStudy(config),
  });
  switch (created.status) {
    case 'created':
      return NextResponse.json({ study: created.study, message: 'Study saved successfully' });
    case 'key-reuse':
      return NextResponse.json({ code: 'IDEMPOTENCY_KEY_REUSE' }, { status: 409 });
    case 'key-consumed':
      return NextResponse.json({ code: 'IDEMPOTENCY_KEY_CONSUMED' }, { status: 409 });
    case 'conflict':
      return NextResponse.json({ error: 'Study already exists' }, { status: 409 });
    case 'quota':
      return NextResponse.json({ retryable: true, reason: 'idempotency-quota' }, { status: 503 });
    case 'ambiguous':
      return NextResponse.json({ retryable: true, reason: 'ambiguous' }, { status: 503 });
    case 'held':
      return workspaceHeldResponse({ route: '/api/studies', reason: created.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    default:
      return NextResponse.json({ retryable: true, reason: 'unavailable' }, { status: 503 });
  }
}
