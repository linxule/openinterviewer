// POST /api/studies/[id]/speak - neural speech for **Try it** (or previewing a
// greeting/question) from the researcher's draft. Edit/practice authority is
// checked like `tryDraft`, then the researcher 'greeting' budget is charged,
// then one TTS call runs over AI Gateway. Audio is returned directly and stored
// nowhere.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { noStoreJson } from '@/lib/noStoreJson';
import { isProviderType } from '@/lib/providerRegistry';
import { isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import type { AIProviderType } from '@/types';
import { researcherAiLimitedResponse, researcherAiUnavailableResponse } from '@/lib/researcherAiBudget';
import { chargePersonAiBudget, withResearcherRoute } from '@/lib/reading/routeActor';
import { checkPracticeAccess } from '@/lib/reading/tryDraft';
import { MAX_SPEECH_TEXT_CHARS, speechSynthesisAvailable, synthesizeSpeech } from '@/lib/speech/synthesizeSpeech';
import { PAID_CALL_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/speak';
const MAX_SPEECH_BODY_BYTES = 32_768;

type SpeechInput = { text: string; language?: InterviewLanguage; provider?: AIProviderType };

export const POST = withResearcherRoute<SpeechInput>({
  route: ROUTE,
  method: 'POST',
  failure: { error: 'Failed to synthesize speech', retryable: true },
  states: PAID_CALL_STATES,
  readinessTiming: 'after-parse',
  maxBytes: MAX_SPEECH_BODY_BYTES,
  invalidBody: (status) => (status === 413 ? 'This request is too large.' : 'This request is malformed.'),
  parse(body) {
    if (typeof body.text !== 'string' || body.text.length < 1 || body.text.length > MAX_SPEECH_TEXT_CHARS) {
      return noStoreJson({ error: 'Text must be between 1 and 4,000 characters.' }, 400);
    }
    if (body.language !== undefined && !isInterviewLanguage(body.language)) {
      return noStoreJson({ error: 'This request is malformed.' }, 400);
    }
    if (body.provider !== undefined && !isProviderType(body.provider)) {
      return noStoreJson({ error: 'This request is malformed.' }, 400);
    }
    return {
      text: body.text,
      ...(body.language !== undefined ? { language: body.language } : {}),
      ...(body.provider !== undefined ? { provider: body.provider } : {}),
    };
  },
  async handle({ actor, studyId, store, methods, keys }, input) {
    const access = await checkPracticeAccess(methods, actor, studyId);
    if (!access.ok) {
      const failure = access.failure;
      if (failure.status === 'held') {
        return workspaceHeldResponse({ route: ROUTE, reason: failure.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
      }
      if (failure.status === 'forbidden') return noStoreJson({ error: failure.error }, 403);
      return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }

    if (!speechSynthesisAvailable(keys, input.provider)) {
      return noStoreJson({ status: 'speech-unavailable', error: 'Speech synthesis is not configured on the server.' }, 503);
    }

    const budget = await chargePersonAiBudget(store, 'greeting', actor);
    if (budget.status === 'limited') return researcherAiLimitedResponse(budget.retryAfterSeconds);
    if (budget.status === 'held') {
      return workspaceHeldResponse({ route: ROUTE, reason: budget.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    }
    if (budget.status !== 'admitted') return researcherAiUnavailableResponse();

    const outcome = await synthesizeSpeech({
      text: input.text,
      ...(input.provider ? { preferredProvider: input.provider } : {}),
      keys,
    });
    if (!outcome.ok) {
      return outcome.reason === 'unavailable'
        ? noStoreJson({ status: 'speech-unavailable', error: 'Speech synthesis is not configured on the server.' }, 503)
        : noStoreJson({ status: 'speech-failed', error: 'Speech synthesis failed.' }, outcome.reason === 'timeout' ? 504 : 502);
    }
    return new NextResponse(outcome.audioBytes, {
      status: 200,
      headers: { 'Content-Type': outcome.contentType, 'Cache-Control': 'private, no-store' },
    });
  },
});
