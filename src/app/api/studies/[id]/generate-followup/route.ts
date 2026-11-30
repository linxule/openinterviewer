// POST /api/studies/[id]/generate-followup - Generate follow-up study from synthesis
// Server-side only - requires authenticated session
// Uses AI to suggest new research questions based on findings

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getInterviewProvider } from '@/lib/providers';
import { getRequestContext, providerKeysFromContext } from '@/lib/researcherContext';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { mapReadinessHold, mapStudyLoad, PAID_CALL_STATES } from '@/lib/storeResponses';
import { StudyConfig } from '@/types';
import { researcherAiBudgetResponse } from '@/lib/researcherAiBudget';
import { providerErrorResponse } from '@/lib/providerErrorResponse';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';

const ROUTE = '/api/studies/[id]/generate-followup';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return notReady;

    const { id: studyId } = await params;

    const gated = await getRequestContext();
    const denied = workspaceUnavailableResponse(gated);
    if (denied) return denied;
    if (!gated.authorized || !gated.context) {
      return NextResponse.json({ error: gated.error || 'Unauthorized' }, { status: 401 });
    }

    const store = gated.context.store;
    // A paid call without a write: allowed while the workspace is open or
    // draining, refused while frozen or in recovery.
    const readiness = await store.readiness();
    if (readiness.status === 'unavailable') {
      return NextResponse.json({ error: 'Study storage is temporarily unavailable.', retryable: true }, { status: 503 });
    }
    const held = mapReadinessHold(readiness, PAID_CALL_STATES, ROUTE);
    if (held) return held;

    const [loadedStudy, loadedAggregate] = await Promise.all([store.getStudy(studyId), store.getAggregate(studyId)]);
    const studyMapped = mapStudyLoad(loadedStudy);
    if (!studyMapped.ok) return NextResponse.json(studyMapped.body, { status: studyMapped.status });
    const parentStudy = studyMapped.study;

    if (loadedAggregate.status === 'unavailable') {
      return NextResponse.json(
        { error: 'Analysis storage is temporarily unavailable.', retryable: true },
        { status: 503 },
      );
    }
    if (loadedAggregate.status === 'not-found') {
      return NextResponse.json(
        { error: 'Run the aggregate analysis for this study before generating a follow-up.' },
        { status: 409 },
      );
    }
    const synthesis = loadedAggregate.aggregate;

    const budgetLimited = await researcherAiBudgetResponse(request, 'followup', store, ROUTE);
    if (budgetLimited) return budgetLimited;

    let provider;
    try {
      provider = getInterviewProvider(parentStudy.config, providerKeysFromContext(gated.context));
    } catch {
      return NextResponse.json(
        { error: 'AI provider is not configured on the server.' },
        { status: 502 }
      );
    }

    // Generate follow-up study suggestions
    let suggestions;
    try {
      suggestions = await provider.generateFollowupStudy(
        parentStudy.config,
        synthesis
      );
    } catch (providerError) {
      return providerErrorResponse(providerError);
    }

    // Build pre-filled config for follow-up study
    const followUpConfig: Partial<StudyConfig> = {
      name: suggestions.value.name,
      description: `Follow-up study based on "${parentStudy.config.name}"`,
      researchQuestion: suggestions.value.researchQuestion,
      coreQuestions: suggestions.value.coreQuestions,
      topicAreas: synthesis.commonThemes?.length > 0
        ? synthesis.commonThemes.slice(0, 5).map(t => t.theme)
        : parentStudy.config.topicAreas,
      profileSchema: parentStudy.config.profileSchema,
      aiBehavior: parentStudy.config.aiBehavior,
      interviewerInstructions: parentStudy.config.interviewerInstructions,
      consentText: parentStudy.config.consentText,
      interviewLanguages: parentStudy.config.interviewLanguages,
      consentTextTranslations: parentStudy.config.consentTextTranslations,
      voiceInput: parentStudy.config.voiceInput,
      researcherContact: parentStudy.config.researcherContact,
      aiProvider: parentStudy.config.aiProvider,
      aiModel: parentStudy.config.aiModel,
      enableReasoning: parentStudy.config.enableReasoning,
      parentStudyId: parentStudy.id,
      parentStudyName: parentStudy.config.name,
      generatedFrom: 'synthesis'
    };

    return NextResponse.json({
      followUpConfig,
      generation: suggestions.execution,
      parentStudy: {
        id: parentStudy.id,
        name: parentStudy.config.name
      }
    });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json(
      { error: 'Failed to generate follow-up study' },
      { status: 500 }
    );
  }
}
