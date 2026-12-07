export const dynamic = 'force-dynamic';
export const maxDuration = 180;

import { noStoreJson } from '@/lib/noStoreJson';
import { MAX_EXPLORATION_ARTIFACT_BYTES } from '@/lib/exploration/validation';
import { chargePersonAiBudget, withResearcherRoute } from '@/lib/reading/routeActor';
import { askWholeTranscripts, listTranscriptQuestions, saveTranscriptQuestion } from '@/lib/reading/studyActions';
import { RESEARCHER_MUTATION_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/ask';

export const GET = withResearcherRoute({
  route: ROUTE, method: 'GET',
  failure: { error: 'Saved answers could not be read.', retryable: true },
  async handle({ actor, studyId, methods, store }) {
    const outcome = await listTranscriptQuestions({
      actor,
      studyId,
      methods,
      notebook: store.exploration(actor),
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
  },
});

export const POST = withResearcherRoute({
  route: ROUTE, method: 'POST',
  failure: { error: 'The question could not be confirmed.', retryable: true },
  states: RESEARCHER_MUTATION_STATES,
  readinessTiming: 'before-body',
  maxBytes: 16_384,
  invalidBody: 'Invalid question.',
  parse({ question, interviewIds, parentAnswerId }) {
    if (typeof question !== 'string') return noStoreJson({ error: 'Enter a question.' }, 400);
    return {
      question,
      ...(Array.isArray(interviewIds) ? { interviewIds: interviewIds as string[] } : {}),
      ...(typeof parentAnswerId === 'string' ? { parentAnswerId } : {}),
    };
  },
  async handle({ actor, studyId, methods, store, keys, receiptSecret, request }, input) {
    const outcome = await askWholeTranscripts({
      actor,
      studyId,
      ...input,
      idempotencyKey: request.headers.get('Idempotency-Key') ?? '',
      methods,
      notebook: store.exploration(actor),
      keys,
      receiptSecret,
      chargeBudget: () => chargePersonAiBudget(store, 'exploration', actor),
    });

    switch (outcome.status) {
      case 'answered':
        return noStoreJson({ answer: outcome.answer, ...(outcome.unsaved ? { unsaved: true, saveReceipt: outcome.saveReceipt } : {}) });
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
      case 'unreadable': {
        const named = outcome.interviews.map((number) => `Interview ${number}`).join(', ');
        const them = outcome.interviews.length === 1 ? 'it' : 'them';
        return noStoreJson({
          error: `${named} can’t be read, so nothing was asked. Leave ${them} out of the interviews and ask again.`,
          unreadable: outcome.interviews,
        }, 422);
      }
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
  },
});

export const PUT = withResearcherRoute({
  route: ROUTE, method: 'PUT',
  failure: { error: 'Saving this answer could not be confirmed.', retryable: true },
  states: RESEARCHER_MUTATION_STATES,
  readinessTiming: 'before-body',
  maxBytes: MAX_EXPLORATION_ARTIFACT_BYTES + 1024,
  invalidBody: 'Invalid unsaved answer.',
  parse: ({ answer, saveReceipt }) => ({ answer, saveReceipt }),
  async handle({ actor, studyId, store, receiptSecret }, { answer, saveReceipt }) {
    const outcome = await saveTranscriptQuestion({
      studyId, answer, saveReceipt, receiptSecret,
      notebook: store.exploration(actor),
    });
    switch (outcome.status) {
      case 'saved':
        return noStoreJson({ answer: outcome.answer });
      case 'invalid':
        return noStoreJson({ status: 'invalid', error: 'Invalid unsaved answer.' }, 400);
      case 'forbidden':
        return noStoreJson({ error: 'You cannot save answers in this project.' }, 403);
      case 'not-found':
        return noStoreJson({ error: 'Study or answer not found.' }, 404);
      case 'conflict':
        return noStoreJson({ error: 'This answer conflicts with the stored record.' }, 409);
      case 'unavailable':
        return noStoreJson({ error: 'Saving this answer could not be confirmed. No provider request was made.', retryable: true }, 503);
    }
  },
});
