// POST /api/studies/[id]/try - "Try it": one practice interviewer turn from the
// editor's unsaved draft. The draft and the practice turns come from the
// browser; the draft is validated before any store or provider call. Only an
// editor or owner of the study's project (or of a project in this workspace,
// when trying an unsaved new study) may run it. The turn is built and sent by
// the same functions as a participant's, charged to the person's AI budget, and
// stored nowhere.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { noStoreJson } from '@/lib/noStoreJson';
import { providerErrorResponse } from '@/lib/providerErrorResponse';
import { ProviderFailure, ProviderTimeoutError } from '@/lib/providerErrors';
import { INTERVIEW_DEADLINE_MS } from '@/lib/providers/shared';
import { tryDraft, validateTryDraft, type TryDraftOutcome } from '@/lib/reading/tryDraft';
import { chargePersonAiBudget, withResearcherRoute } from '@/lib/reading/routeActor';
import { researcherAiLimitedResponse, researcherAiUnavailableResponse } from '@/lib/researcherAiBudget';
import { PAID_CALL_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/try';
/** A draft protocol in every language plus a conversation at the model input limit. */
const MAX_TRY_BODY_BYTES = 2 * 1024 * 1024;

function outcomeResponse(outcome: TryDraftOutcome): NextResponse {
  switch (outcome.status) {
    case 'reply':
      return noStoreJson({ reply: outcome.reply, execution: outcome.execution });
    case 'invalid':
      return noStoreJson({ error: outcome.error, ...(outcome.problems ? { problems: outcome.problems } : {}) }, outcome.httpStatus);
    case 'forbidden':
      return noStoreJson({ error: outcome.error }, 403);
    case 'not-found':
      return noStoreJson({ status: 'not-found' }, 404);
    case 'held':
      return workspaceHeldResponse({ route: ROUTE, reason: outcome.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    case 'limited':
      return researcherAiLimitedResponse(outcome.retryAfterSeconds);
    case 'provider-unconfigured':
      return noStoreJson({ error: 'AI provider is not configured on the server.' }, 502);
    case 'timeout':
      return providerErrorResponse(new ProviderTimeoutError(INTERVIEW_DEADLINE_MS));
    case 'failed':
      return outcome.kind === 'unknown'
        ? NextResponse.json({ error: 'Failed to generate response' }, { status: 500 })
        : providerErrorResponse(new ProviderFailure(outcome.kind, ''));
    case 'unavailable':
      return outcome.kind === 'budget'
        ? researcherAiUnavailableResponse()
        : noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
  }
}

export const POST = withResearcherRoute({
  route: ROUTE, method: 'POST',
  failure: { error: 'Failed to try the draft' },
  states: PAID_CALL_STATES,
  readinessTiming: 'after-parse',
  maxBytes: MAX_TRY_BODY_BYTES,
  invalidBody: (status) => status === 413 ? 'This draft is too large to try.' : 'This request is malformed.',
  parse(body) {
    const parsed = validateTryDraft(body);
    return parsed.ok ? parsed.value : outcomeResponse(parsed.outcome);
  },
  async handle({ actor, studyId, store, methods, keys }, draft) {
    return outcomeResponse(await tryDraft({
      actor, studyId, methods, keys, draft,
      chargeBudget: operation => chargePersonAiBudget(store, operation, actor),
    }));
  },
});
