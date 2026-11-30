// POST /api/generate-link - Generate an opaque participant share link.
// GET exchanges the one-time URL credential for a short-lived HttpOnly session.
// Requires researcher authentication AND a canonically saved study: only the
// study id is read from the posted studyConfig, and the record is fetched server-side.
// Participant access authority is re-checked server-side at request time.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { StudyConfig, LinkExpirationOption } from '@/types';
import { getRequestContext, resolveParticipantOrPreviewContext } from '@/lib/researcherContext';
import { linkStorageFailure, mapStudyLoad } from '@/lib/storeResponses';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import {
  createParticipantSessionToken,
  getParticipantSessionCookieOptions,
  getParticipantSessionCookieName,
  PARTICIPANT_SESSION_HEADER_NAME,
} from '@/lib/auth';
import { getAppBaseUrl } from '@/lib/appBaseUrl';
import { missingProviderCredential } from '@/lib/providerAvailability';
import { validateStudyConfig } from '@/lib/studyConfigValidation';
import { currentProviderTransport } from '@/lib/transportDisclosure';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { PARTICIPANT_EXCHANGE_HELD_COPY, researcherHeldCopy, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { resolveWorkspaceStore } from '@/lib/storage/resolve';
import type { LinkLoadOutcome, WorkspaceStorePort } from '@/lib/storage/types';

const STUDY_ID_PATTERN = /^[a-zA-Z0-9-]+$/;
const ROUTE = '/api/generate-link';

// Legacy researcher clients (StudyDetail) still post the complete saved study
// config although only its id is read. The cap admits every valid 128 KiB
// study config plus its wrapper, the same bound as the greeting route.
const GENERATE_LINK_REQUEST_MAX_BYTES = 140_000;

const DAY_MS = 24 * 60 * 60 * 1000;

const getExpirationTime = (option: LinkExpirationOption | undefined, now: number): number | null => {
  switch (option) {
    case '7days': return now + 7 * DAY_MS;
    case '30days': return now + 30 * DAY_MS;
    case '90days': return now + 90 * DAY_MS;
    case 'never': return null;
    default: return now + 30 * DAY_MS;
  }
};

// A link store result that could not be established is a retryable 503.
function linkStorageFailureResponse(
  result: { status: string },
  audience: 'researcher' | 'participant',
  extra: Record<string, unknown> = {},
  headers?: HeadersInit,
): NextResponse | null {
  const failure = linkStorageFailure(result, audience);
  if (!failure) return null;
  return NextResponse.json(
    { ...extra, error: failure.error, retryable: failure.retryable },
    { status: failure.statusCode, headers },
  );
}

// Participant exchange responses set (or refuse) a session cookie: never cache.
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

// Link exchange resolves the opaque code through the workspace store. A store
// that cannot be constructed is a retryable storage failure.
async function exchangeLink(code: string): Promise<LinkLoadOutcome> {
  let store: WorkspaceStorePort;
  try {
    store = resolveWorkspaceStore();
  } catch (error) {
    logRequestFailure({ event: 'workspace.store', route: ROUTE, method: 'GET', reason: 'unavailable' }, error);
    return { status: 'unavailable' };
  }
  return store.resolveParticipantLinkByCode({ code, now: Date.now(), purpose: 'exchange' });
}

export async function POST(request: Request) {
  const notReady = deploymentNotReadyResponse(ROUTE);
  if (notReady) return notReady;
  try {
    const parsedBody = await readBoundedJsonObject(request, GENERATE_LINK_REQUEST_MAX_BYTES);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.status === 413 ? 'Request body is too large' : 'Invalid request body' },
        { status: parsedBody.status }
      );
    }
    const { studyConfig } = parsedBody.value as { studyConfig?: Partial<StudyConfig> };

    // Only the study id is read from the posted studyConfig
    const studyId = typeof studyConfig?.id === 'string' ? studyConfig.id : '';
    if (!studyId || !STUDY_ID_PATTERN.test(studyId)) {
      return NextResponse.json(
        { error: 'Missing or invalid study ID' },
        { status: 400 }
      );
    }

    const gated = await getRequestContext();
    const denied = workspaceUnavailableResponse(gated);
    if (denied) return denied;
    if (!gated.authorized || !gated.context) {
      return NextResponse.json(
        {
          error: gated.error || 'Unauthorized',
          retryable: gated.retryable,
          ...(gated.reason ? { reason: gated.reason } : {}),
        },
        { status: gated.statusCode ?? 401 },
      );
    }

    // Mint links only for canonically saved studies
    const loaded = await gated.context.store.getStudy(studyId);
    const mapped = mapStudyLoad(
      loaded,
      'Study not found. Save the study before generating a participant link.',
    );
    if (!mapped.ok) return NextResponse.json(mapped.body, { status: mapped.status });

    const validatedStudy = validateStudyConfig(mapped.study.config);
    if (!validatedStudy.ok) {
      return NextResponse.json({
        error: 'Review and save this study with an explicit AI provider and model before creating participant links.',
        code: 'STUDY_REQUIRES_RESAVE',
      }, { status: 409 });
    }
    const savedConfig = validatedStudy.config;
    if (savedConfig.linksEnabled === false) {
      return NextResponse.json(
        { error: 'Participant links are disabled for this study.' },
        { status: 409 }
      );
    }

    let missingProvider;
    try {
      missingProvider = missingProviderCredential(gated.context, savedConfig);
    } catch {
      return NextResponse.json({ error: 'The selected AI provider is invalid.' }, { status: 400 });
    }
    if (missingProvider) {
      return NextResponse.json({
        error: 'Connect a key for the selected AI provider before creating a participant link.',
        code: 'PROVIDER_NOT_CONFIGURED',
        provider: missingProvider,
      }, { status: 409 });
    }

    const now = Date.now();
    const studyRevision = mapped.study.revision ?? 1;
    const expiresAt = getExpirationTime(savedConfig.linkExpiration, now);
    // The workspace store re-checks the study, its revision and link status
    // at the write.
    const created = await gated.context.store.createParticipantLink({ studyId, studyRevision, expiresAt, now });
    const linkDenied = linkStorageFailureResponse(created, 'researcher');
    if (linkDenied) return linkDenied;
    if (created.status === 'held') {
      return workspaceHeldResponse({
        route: ROUTE,
        reason: created.reason,
        ...researcherHeldCopy('Participant links cannot be created'),
      });
    }
    if (created.status === 'study-not-found') {
      return NextResponse.json(
        { error: 'Study not found. Save the study before generating a participant link.' },
        { status: 404 }
      );
    }
    if (created.status === 'links-disabled') {
      return NextResponse.json(
        { error: 'Participant links are disabled for this study.' },
        { status: 409 }
      );
    }
    if (created.status === 'revision-stale') {
      return NextResponse.json(
        { error: 'This study changed while the link was being created. Reload the study and try again.' },
        { status: 409 }
      );
    }
    if (created.status === 'quota-exceeded') {
      return NextResponse.json(
        { error: 'Participant link quota reached. Reuse existing links or wait for expired links to be pruned.' },
        { status: 409 }
      );
    }
    if (created.status !== 'created') {
      return NextResponse.json({ error: 'Unable to create participant link.', retryable: true }, { status: 503 });
    }

    const participantUrl = `${getAppBaseUrl()}/p/${created.code}`;

    return NextResponse.json({
      token: created.code,
      url: participantUrl
    });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/generate-link',
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to generate participant link' },
      { status: 500 }
    );
  }
}

// GET /api/generate-link?token=xxx - Exchange an opaque share code for the
// participant's short-lived HttpOnly session. The historical query name is
// retained for link compatibility; the value is not a JWT or browser bearer.
export async function GET(request: Request) {
  const notReady = deploymentNotReadyResponse(ROUTE);
  if (notReady) return notReady;
  try {
    const { searchParams } = new URL(request.url);
    const code = searchParams.get('token');

    if (!code) {
      return NextResponse.json(
        { error: 'Missing token parameter' },
        { status: 400, headers: NO_STORE }
      );
    }

    const loaded = await exchangeLink(code);
    const linkDenied = linkStorageFailureResponse(loaded, 'participant', { valid: false }, NO_STORE);
    if (linkDenied) return linkDenied;
    // A draining, frozen or recovering workspace starts no new collection;
    // other holds need operator action.
    if (loaded.status === 'held') {
      return workspaceHeldResponse({
        route: ROUTE,
        reason: loaded.reason,
        ...PARTICIPANT_EXCHANGE_HELD_COPY,
        body: { valid: false },
      });
    }
    if (loaded.status !== 'found') {
      return NextResponse.json(
        { valid: false, error: 'This participant link is invalid, expired, or revoked.' },
        { status: 403, headers: NO_STORE },
      );
    }

    const sessionHandle = crypto.randomUUID();
    const sessionToken = await createParticipantSessionToken(loaded.link, sessionHandle);
    const sessionCookieName = getParticipantSessionCookieName(sessionHandle);
    const liveRequest = new Request(request.url, {
      headers: {
        Cookie: `${sessionCookieName}=${sessionToken}`,
        [PARTICIPANT_SESSION_HEADER_NAME]: sessionHandle,
      },
    });
    const live = await resolveParticipantOrPreviewContext(liveRequest);
    // A hold that began after the exchange refuses like the exchange's own.
    if (live.holdReason !== undefined) {
      return workspaceHeldResponse({
        route: ROUTE,
        reason: live.holdReason,
        ...PARTICIPANT_EXCHANGE_HELD_COPY,
        body: { valid: false },
      });
    }
    if (!live.valid) {
      return NextResponse.json(
        { valid: false, error: live.error || 'Participant link is no longer active', retryable: live.retryable },
        { status: live.statusCode ?? 403, headers: NO_STORE }
      );
    }

    if (!live.study) {
      return NextResponse.json({ valid: false, error: 'Study is no longer active.' }, { status: 403, headers: NO_STORE });
    }

    // The transport the consent page discloses: the one a request for this
    // study's provider uses on the current route. An invalid route starts no
    // session rather than disclosing a guess.
    const current = currentProviderTransport(live.context ?? {}, live.study.config.aiProvider);
    if (!current.ok) {
      return NextResponse.json(
        { valid: false, error: 'This study is not available right now.', retryable: false },
        { status: 503, headers: NO_STORE },
      );
    }
    const aiTransport = current.transport;

    // Prompts are built server-side from the canonical study; the researcher's
    // instructions to the interviewer never need to reach the participant's browser.
    const { interviewerInstructions: _interviewerInstructions, ...participantStudyConfig } = live.study.config;
    const response = NextResponse.json({
      valid: true,
      data: {
        studyConfig: participantStudyConfig,
        sessionHandle,
        aiTransport,
      },
    }, { headers: NO_STORE });
    const remainingSeconds = loaded.link.expiresAt
      ? Math.min(4 * 60 * 60, Math.max(1, Math.floor((loaded.link.expiresAt - Date.now()) / 1000)))
      : undefined;
    response.cookies.set(
      sessionCookieName,
      sessionToken,
      getParticipantSessionCookieOptions(remainingSeconds)
    );
    return response;
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/generate-link',
      method: 'GET',
      status: 400,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { valid: false, error: 'Invalid or expired token' },
      { status: 400, headers: NO_STORE }
    );
  }
}
