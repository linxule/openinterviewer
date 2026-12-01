export const dynamic = 'force-dynamic';

import { noStoreJson } from '@/lib/noStoreJson';
import { chargePersonAiBudget, resolveAnalysisRoute } from '@/lib/reading/routeActor';
import { generateFollowupFromComparison } from '@/lib/reading/studyActions';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { mapReadinessHold, PAID_CALL_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/followup';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resolved = await resolveAnalysisRoute(request, ROUTE, { mutation: true });
    if (!resolved.ok) return resolved.response;

    const { id: studyId } = await params;
    const parsed = await readBoundedJsonObject(request, 16_384);
    if (!parsed.ok) return noStoreJson({ error: 'Invalid follow-up request.' }, parsed.status);
    const { crossCaseId, patternId } = parsed.value;
    if (
      typeof crossCaseId !== 'string' || crossCaseId.length === 0 || crossCaseId.length > 200
      || typeof patternId !== 'string' || patternId.length === 0 || patternId.length > 200
    ) {
      return noStoreJson({ error: 'Choose a comparison finding to start from.' }, 400);
    }

    const readiness = await resolved.store.readiness();
    if (readiness.status === 'unavailable') {
      return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }
    const held = mapReadinessHold(readiness, PAID_CALL_STATES, ROUTE);
    if (held) return held;

    const idempotencyKey = request.headers.get('Idempotency-Key') ?? '';
    const outcome = await generateFollowupFromComparison({
      actor: resolved.actor,
      studyId,
      crossCaseId,
      patternId,
      idempotencyKey,
      methods: resolved.methods,
      drafts: resolved.store.followupDraft,
      keys: resolved.keys,
      chargeBudget: () => chargePersonAiBudget(resolved.store, 'followup', resolved.actor),
    });

    switch (outcome.status) {
      case 'generated':
        return noStoreJson({ protocol: outcome.protocol, suggestion: outcome.suggestion, execution: outcome.execution });
      case 'invalid':
        return noStoreJson({ error: 'Provide a valid request key.' }, 400);
      case 'key-reuse':
        return noStoreJson({ error: 'This request key was already used for another finding.' }, 409);
      case 'in-progress':
        return noStoreJson({ error: 'This follow-up draft is still running.', inProgress: true }, 409);
      case 'recovery-required':
        return noStoreJson(
          { error: 'The follow-up draft was interrupted before its outcome was confirmed.', recoveryRequired: true },
          504,
        );
      case 'not-found':
        return noStoreJson({ error: 'Comparison finding not found.' }, 404);
      case 'forbidden':
        return noStoreJson({ error: 'You cannot start a follow-up study in this project.' }, 403);
      case 'limited':
        return noStoreJson(
          { error: 'AI budget limit reached. Try again shortly.', retryAfterSeconds: outcome.retryAfterSeconds },
          429,
          { 'Retry-After': String(Math.max(1, Math.ceil(outcome.retryAfterSeconds))) },
        );
      case 'provider-unconfigured':
        return noStoreJson({ error: 'The comparison model is not configured on this installation.' }, 502);
      case 'failed':
        return noStoreJson({ error: 'Could not draft the follow-up study.' }, 502);
      case 'unavailable':
        return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ error: 'Could not draft the follow-up study.' }, 500);
  }
}
