// POST /api/interviews/save - Save completed interview
// Validates participant token or admin session for security
// Server-side validation ensures data integrity
// Idempotent: a completed interview is created once and then immutable.
// Exact retries are successful no-ops; conflicting reuse of an id is rejected.
//
// Save first, analyze later. The transcript is durable the moment the
// participant finishes: this route persists with `synthesis: null` and
// `analysis: { status: 'pending', ... }` and never calls a provider. The same
// transaction that persists the transcript re-checks link, revision and
// consent and commits the initial analysis job with its frozen inputs. The
// Queue consumer runs that job; the researcher-triggered
// `POST /api/interviews/[id]/analyze` is the recovery path for everything
// that run cannot finish.

export const maxDuration = 120;

import { createHash } from 'crypto';
import { NextResponse } from 'next/server';
import {
  resolveParticipantOrPreviewContext,
  selectedStudyIdFromParticipantBody,
} from '@/lib/researcherContext';
import {
  frozenAnalysisInput,
  loadCanonicalStudy,
  PARTICIPANT_SAVE_HELD_COPY,
  participantContextRefusal,
  workspaceHeldResponse,
} from '@/lib/canonicalStudy';
import { StoredInterview } from '@/types';
import { validateInterviewSubmission } from '@/lib/interviewSubmission';
import { participantAdmissionRefusal, savePersistRatePlanOrResponse } from '@/lib/rateLimit';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { consentTextFor, hasLanguageSetting } from '@/lib/i18n/languages';
import { participantLanguageFromBody } from '@/lib/i18n/participantLanguage';
import { createRequestId, logRequestEvent, logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import type { ParticipantConsentRecord } from '@/lib/storage/types';

const ROUTE = '/api/interviews/save';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)])
    );
  }
  return value;
}

function submissionFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

export async function POST(request: Request) {
  // A not-ready deployment and a Workers subrequest are refused before any
  // storage or persistence.
  const notReady = deploymentNotReadyResponse(ROUTE);
  if (notReady) return notReady;
  const subrequest = participantAdmissionRefusal('save');
  if (subrequest) return subrequest;
  try {
    const parsedBody = await readBoundedJsonObject(request, 512_000);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.status === 413 ? 'Interview submission is too large.' : 'Interview submission is malformed.' },
        { status: parsedBody.status }
      );
    }
    const body = parsedBody.value;
    const selectedStudyId = selectedStudyIdFromParticipantBody(body);

    const resolved = await resolveParticipantOrPreviewContext(request, { selectedStudyId });
    const {
      valid,
      context,
      studyId,
      isAdmin,
      linkId,
      participantSessionId,
      studyRevision,
    } = resolved;
    if (!valid || !context) {
      return participantContextRefusal(resolved, {
        route: ROUTE,
        error: 'Valid participant token or admin session required',
        held: PARTICIPANT_SAVE_HELD_COPY,
      });
    }
    let clientData;
    try {
      clientData = validateInterviewSubmission(body);
    } catch {
      return NextResponse.json({ error: 'Interview submission is malformed or exceeds allowed limits.' }, { status: 400 });
    }

    // A participant token is the study authority. A body id is only a
    // consistency assertion; authenticated researcher previews may select a
    // saved study by body id.
    if (!isAdmin && clientData.studyId && studyId !== clientData.studyId) {
      return NextResponse.json(
        { error: 'Study ID mismatch - token is for a different study' },
        { status: 403 }
      );
    }

    if (isAdmin && !clientData.studyId) {
      return NextResponse.json(
        { error: 'Missing required fields: id, transcript, and studyId for researcher preview' },
        { status: 400 }
      );
    }

    if (!isAdmin && (!participantSessionId || !linkId || studyRevision === undefined)) {
      return NextResponse.json({ error: 'Participant session authority is incomplete.' }, { status: 401 });
    }

    const canonical = await loadCanonicalStudy({
      store: context.store,
      tokenStudyId: studyId,
      legacyBodyStudyId: clientData.studyId,
      isAdmin,
    });
    if (!canonical.ok) return canonical.response;

    // The participant's language: its consent text is the one verified, and
    // a study with a language setting records it on the interview.
    const chosen = participantLanguageFromBody(canonical.study.config, body);
    if (!chosen.ok) return chosen.response;
    const interviewLanguageMember = hasLanguageSetting(canonical.study.config)
      ? { interviewLanguage: chosen.language }
      : {};

    const consentBinding = {
      participantSessionId: participantSessionId!,
      studyId: canonical.study.id,
      studyRevision: canonical.study.revision ?? 1,
      consentText: consentTextFor(canonical.study.config, chosen.language),
    };
    let consentRecord: ParticipantConsentRecord | null = null;
    if (!isAdmin) {
      const consent = await context.store.verifyConsent({ ...consentBinding, now: Date.now() });
      if (consent.status === 'unavailable') {
        return NextResponse.json(
          { error: 'Unable to verify participant consent. Interview not saved. Please try again.', retryable: true },
          { status: 503 }
        );
      }
      if (consent.status !== 'accepted') {
        return NextResponse.json(
          { error: 'Verified participant consent is required before saving.', code: 'CONSENT_REQUIRED' },
          { status: 428 }
        );
      }
      consentRecord = consent.consent;
    }

    // Researcher preview exercises the real provider (via /api/synthesis) and
    // the canonical study, but must never contaminate the participant dataset
    // or lock/count the study. Nothing above needed the body's synthesis
    // field — the researcher preview has no receipt to verify and no record
    // to write, so it returns before either.
    if (isAdmin) {
      return NextResponse.json({
        success: true,
        id: clientData.id,
        created: false,
        preview: true,
      });
    }

    // 401 incomplete authority; a missing salt is 503 and a subrequest 403
    // (never the generic 500).
    const ratePlan = savePersistRatePlanOrResponse(
      canonical.study.id,
      { sessionId: participantSessionId, linkId }
    );
    if (ratePlan.status === 'refused') return ratePlan.response;
    const rateLimits = ratePlan.rows;

    // The transport disclosed at consent (absent = direct) travels with the
    // record and the initial generation. Saving makes no provider call, so it
    // is never refused for coverage.
    const consentTransport = consentRecord!.disclosedTransport === 'cloudflare-gateway'
      ? 'cloudflare-gateway' as const
      : undefined;
    // The store commits the initial analysis job with the save, so its frozen
    // inputs (with the explicit model) are resolved before persistence.
    const frozen = frozenAnalysisInput(canonical.study, consentTransport);
    if (!frozen.ok) return frozen.response;
    const initialAnalysis = frozen.input;

    const commitment = canonical.study.config.aiProviderCommitment;
    const providerCommitmentMember = commitment ? { providerCommitment: commitment } : {};

    // Build the interview with server-controlled identity and timestamps.
    const now = Date.now();
    const interviewId = `session-${participantSessionId}`;
    const defaultProfile = {
      id: interviewId,
      fields: [],
      rawContext: '',
      timestamp: now
    };
    const interview: StoredInterview = {
      id: interviewId,
      studyId: canonical.study.id,
      studyName: canonical.study.config.name,
      // Original context is server-owned and immutable alongside the
      // transcript. It must never be replaced by a later study revision.
      collectionConfig: structuredClone(canonical.study.config),
      participantProfile: clientData.participantProfile || defaultProfile,
      transcript: clientData.transcript,
      // A participant save carries no synthesis: the analysis is a second,
      // retryable, researcher-owned act performed entirely on the server.
      // No aiProvider/aiModel/requestedAiModel/routedProvider either — this
      // record has not been analyzed yet. They are written by the analysis
      // writer, once, when it succeeds.
      synthesis: null,
      behaviorData: clientData.behaviorData,
      // Server-controlled timestamps - don't trust client-provided values
      // Accept client createdAt only if in the past and within 30 days
      createdAt: clientData.createdAt && clientData.createdAt < now && clientData.createdAt > now - 30 * 24 * 60 * 60 * 1000
        ? clientData.createdAt
        : now,
      completedAt: now,  // Always server-generated
      status: 'completed',  // Always set by server
      studyRevision: canonical.study.revision ?? 1,
      consentHash: consentRecord!.consentHash,
      consentAcceptedAt: consentRecord!.acceptedAt,
      ...(consentTransport ? { consentTransport } : {}),
      // The researcher's own choice, at the revision this session is pinned
      // to. Never from the body: see interviewSubmission.ts's explicit field
      // copy, which drops any client-asserted conducting model.
      conductedByProvider: canonical.study.config.aiProvider,
      conductedByModel: canonical.study.config.aiModel,
      // What the consent notice promised about the provider, at this revision.
      ...providerCommitmentMember,
      ...(canonical.study.config.interviewerInstructions !== undefined
        ? { conductedWithInstructions: canonical.study.config.interviewerInstructions }
        : {}),
      ...interviewLanguageMember,
      analysis: { status: 'pending', attempts: 0, lastAttemptAt: now },
      participantLinkId: linkId,
    };

    // The fingerprint is the identity of the SUBMISSION. It must not cover
    // `analysis` or `synthesis`: the analysis is written later, by a
    // different actor, possibly several times, and a retry arriving after a
    // successful analysis must still recognize its own earlier attempt.
    const fingerprint = submissionFingerprint({
      id: interviewId,
      studyId: canonical.study.id,
      participantProfile: clientData.participantProfile,
      transcript: clientData.transcript,
      behaviorData: clientData.behaviorData,
      createdAt: clientData.createdAt ?? null,
      consentHash: consentRecord!.consentHash,
      consentAcceptedAt: consentRecord!.acceptedAt,
      // Only when present, so a direct fingerprint is unchanged.
      ...(consentTransport ? { consentTransport } : {}),
      conductedByProvider: canonical.study.config.aiProvider,
      conductedByModel: canonical.study.config.aiModel,
      // Only when present, so a fingerprint without a commitment is unchanged.
      ...providerCommitmentMember,
      ...(canonical.study.config.interviewerInstructions !== undefined
        ? { conductedWithInstructions: canonical.study.config.interviewerInstructions }
        : {}),
      // Only when present, so a fingerprint without a language is unchanged.
      ...interviewLanguageMember,
    });

    const persistence = await context.store.persistCompletedInterview({
      interview,
      fingerprint,
      expectedStudyRevision: canonical.study.revision ?? 1,
      allowDisabledLinks: false,
      ratePlan: rateLimits,
      identity: {
        participantSessionId: participantSessionId ?? null,
        linkId: linkId ?? null,
      },
      consent: consentBinding,
      initialAnalysis,
      now,
    });

    if (persistence.status === 'held') {
      // The participant keeps the transcript and can retry once the operator
      // reopens the workspace.
      return workspaceHeldResponse({ route: ROUTE, reason: persistence.reason, ...PARTICIPANT_SAVE_HELD_COPY });
    }
    if (persistence.status === 'unavailable' || persistence.status === 'ambiguous') {
      return NextResponse.json(
        { error: 'Storage is temporarily unavailable. Interview not saved. Please try again.', retryable: true },
        { status: 503 }
      );
    }
    // Write-boundary re-checks of the link and the consent.
    if (persistence.status === 'link-inactive') {
      return NextResponse.json({ error: 'Participant link is no longer active.' }, { status: 403 });
    }
    if (persistence.status === 'consent-required') {
      return NextResponse.json(
        { error: 'Verified participant consent is required before saving.', code: 'CONSENT_REQUIRED' },
        { status: 428 }
      );
    }
    if (persistence.status === 'conflict') {
      return NextResponse.json(
        { error: 'An interview with this id already exists with different content.' },
        { status: 409 }
      );
    }
    if (persistence.status === 'study-not-found') {
      return NextResponse.json({ error: 'This study is no longer active.' }, { status: 404 });
    }
    if (persistence.status === 'links-disabled') {
      return NextResponse.json(
        { error: 'Participant links have been disabled for this study.' },
        { status: 403 }
      );
    }
    if (persistence.status === 'revision-stale') {
      return NextResponse.json(
        { error: 'This study changed before the interview could be saved. Restart with the latest study link.' },
        { status: 409 }
      );
    }
    if (persistence.status === 'rate-limited') {
      return NextResponse.json(
        { error: 'Too many save attempts. Please wait before trying again.', retryable: true },
        { status: 429, headers: { 'Retry-After': '3600' } }
      );
    }
    // Only a known commit is success. An outcome this build does not
    // recognize (a malformed or version-skewed RPC reply) must never let the
    // browser drop the transcript.
    if (persistence.status !== 'created' && persistence.status !== 'duplicate') {
      logRequestEvent({ event: 'workspace.store', route: ROUTE, method: 'POST', status: 503, reason: 'unknown-outcome' });
      return NextResponse.json(
        { error: 'Storage is temporarily unavailable. Interview not saved. Please try again.', retryable: true },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      id: interview.id,
      created: persistence.status === 'created',
      ...(persistence.status === 'duplicate' ? { duplicate: true } : {}),
    });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/interviews/save',
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to save interview' },
      { status: 500 }
    );
  }
}
