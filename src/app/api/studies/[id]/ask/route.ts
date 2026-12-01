export const dynamic = 'force-dynamic';
export const maxDuration = 180;

import { noStoreJson } from '@/lib/noStoreJson';
import { MAX_EXPLORATION_ARTIFACT_BYTES } from '@/lib/exploration/validation';
import { chargePersonAiBudget, resolveAnalysisRoute } from '@/lib/reading/routeActor';
import { askWholeTranscripts, listTranscriptQuestions, saveTranscriptQuestion } from '@/lib/reading/studyActions';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { mapReadinessHold, RESEARCHER_MUTATION_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/ask';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resolved = await resolveAnalysisRoute(request, ROUTE);
    if (!resolved.ok) return resolved.response;

    const { id: studyId } = await params;
    const outcome = await listTranscriptQuestions({
      actor: resolved.actor,
      studyId,
      methods: resolved.methods,
      notebook: resolved.store.exploration,
    });
    switch (outcome.status) {
      case 'answers':
        return noStoreJson({ answers: outcome.answers });
      case 'not-found':
        return noStoreJson({ error: 'Study not found.' }, 404);
      case 'forbidden':
        return noStoreJson({ error: 'Forbidden.' }, 403);
      case 'unavailable':
        return noStoreJson({ error: 'Saved answers could not be read.', retryable: true }, 503);
    }
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'GET',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ error: 'Saved answers could not be read.', retryable: true }, 500);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resolved = await resolveAnalysisRoute(request, ROUTE, { mutation: true });
    if (!resolved.ok) return resolved.response;

    const { id: studyId } = await params;
    const readiness = await resolved.store.readiness();
    if (readiness.status === 'unavailable') {
      return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }
    const held = mapReadinessHold(readiness, RESEARCHER_MUTATION_STATES, ROUTE);
    if (held) return held;

    const parsed = await readBoundedJsonObject(request, 16_384);
    if (!parsed.ok) return noStoreJson({ error: 'Invalid question.' }, parsed.status);
    const idempotencyKey = request.headers.get('Idempotency-Key') ?? '';
    const { question, interviewIds, parentAnswerId } = parsed.value;
    if (typeof question !== 'string') return noStoreJson({ error: 'Enter a question.' }, 400);

    const outcome = await askWholeTranscripts({
      actor: resolved.actor,
      studyId,
      question,
      ...(Array.isArray(interviewIds) ? { interviewIds: interviewIds as string[] } : {}),
      ...(typeof parentAnswerId === 'string' ? { parentAnswerId } : {}),
      idempotencyKey,
      methods: resolved.methods,
      notebook: resolved.store.exploration,
      keys: resolved.keys,
      chargeBudget: () => chargePersonAiBudget(resolved.store, 'exploration', resolved.actor),
    });

    switch (outcome.status) {
      case 'answered':
        return noStoreJson({ answer: outcome.answer, ...(outcome.unsaved ? { unsaved: true } : {}) });
      case 'limited':
        return noStoreJson(
          { error: 'AI budget limit reached. Try again shortly.', retryAfterSeconds: outcome.retryAfterSeconds },
          429,
          { 'Retry-After': String(Math.max(1, Math.ceil(outcome.retryAfterSeconds))) },
        );
      case 'invalid':
        return noStoreJson({ error: 'Enter a question and request key.' }, 400);
      case 'empty':
        return noStoreJson({ error: 'Choose at least one interview with answers.' }, 400);
      case 'too-large':
        return noStoreJson({ error: 'The transcripts exceed one question’s size limit. Narrow the interviews.' }, 413);
      case 'key-reuse':
        return noStoreJson({ error: 'This request key was already used for another question.' }, 409);
      case 'quota':
        return noStoreJson({ error: 'This study has reached its saved-question limit.' }, 429);
      case 'not-found':
        return noStoreJson({ error: 'Study or interview not found.' }, 404);
      case 'forbidden':
        return noStoreJson({ error: 'You cannot ask paid questions in this project.' }, 403);
      case 'provider-unconfigured':
        return noStoreJson({ error: 'The exploration model is not configured on this installation.' }, 502);
      case 'unavailable':
        return noStoreJson({ error: 'The question could not be confirmed.', retryable: true }, 503);
    }
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ error: 'The question could not be confirmed.', retryable: true }, 500);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resolved = await resolveAnalysisRoute(request, ROUTE, { mutation: true });
    if (!resolved.ok) return resolved.response;

    const { id: studyId } = await params;
    const readiness = await resolved.store.readiness();
    if (readiness.status === 'unavailable') {
      return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }
    const held = mapReadinessHold(readiness, RESEARCHER_MUTATION_STATES, ROUTE);
    if (held) return held;

    const parsed = await readBoundedJsonObject(request, MAX_EXPLORATION_ARTIFACT_BYTES + 1024);
    if (!parsed.ok) return noStoreJson({ error: 'Invalid unsaved answer.' }, parsed.status);

    const outcome = await saveTranscriptQuestion({
      actor: resolved.actor,
      studyId,
      answer: parsed.value.answer,
      methods: resolved.methods,
      notebook: resolved.store.exploration,
    });
    switch (outcome.status) {
      case 'saved':
        return noStoreJson({ answer: outcome.answer });
      case 'invalid':
        return noStoreJson({ error: 'Invalid unsaved answer.' }, 400);
      case 'forbidden':
        return noStoreJson({ error: 'You cannot save answers in this project.' }, 403);
      case 'not-found':
        return noStoreJson({ error: 'Study or answer not found.' }, 404);
      case 'conflict':
        return noStoreJson({ error: 'This answer conflicts with the stored record.' }, 409);
      case 'unavailable':
        return noStoreJson({ error: 'Saving this answer could not be confirmed. No provider request was made.', retryable: true }, 503);
    }
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'PUT',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return noStoreJson({ error: 'Saving this answer could not be confirmed.', retryable: true }, 500);
  }
}
