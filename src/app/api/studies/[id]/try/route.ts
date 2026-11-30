// POST /api/studies/[id]/try - "Try it": one practice interviewer turn from the
// editor's unsaved draft. The draft and the practice turns come from the
// browser; the draft is validated before any provider call. The turn is
// built and sent by the same functions as a participant's, charged to the
// researcher budget, and stored nowhere.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { interviewerTurn } from '@/lib/ai';
import { isInterviewLanguage } from '@/lib/i18n/languages';
import { noStoreJson } from '@/lib/noStoreJson';
import { MODEL_INPUT_CHARS, renderTurns, type PromptTurn } from '@/lib/prompts/interview';
import { validateProtocol } from '@/lib/protocol/validate';
import { providerErrorResponse } from '@/lib/providerErrorResponse';
import { providerFor } from '@/lib/providers';
import { validatePracticeTurns } from '@/lib/providerValidation';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { createRequestId, logRequestFailure } from '@/lib/requestLog';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { researcherAiBudgetResponse } from '@/lib/researcherAiBudget';
import { getRequestContext, providerKeysFromContext } from '@/lib/researcherContext';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { mapReadinessHold, PAID_CALL_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/try';
/** A draft protocol in every language plus a conversation at the model input limit. */
const MAX_TRY_BODY_BYTES = 2 * 1024 * 1024;
const MAX_MINUTES = 7 * 24 * 60;

function refused(error: string, status = 400): NextResponse {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  try {
    const notReady = deploymentNotReadyResponse(ROUTE);
    if (notReady) return notReady;

    const gated = await getRequestContext();
    const denied = workspaceUnavailableResponse(gated);
    if (denied) return denied;
    if (!gated.authorized || !gated.context) {
      return NextResponse.json({ error: gated.error || 'Unauthorized' }, { status: 401 });
    }

    const parsed = await readBoundedJsonObject(request, MAX_TRY_BODY_BYTES);
    if (!parsed.ok) {
      return refused(parsed.status === 413 ? 'This draft is too large to try.' : 'This request is malformed.', parsed.status);
    }
    const body = parsed.value;

    const draft = validateProtocol(body.protocol);
    if (!draft.ok) return NextResponse.json({ error: 'This draft cannot be tried yet.', problems: draft.problems }, { status: 400 });
    const protocol = draft.protocol;
    if (!isInterviewLanguage(body.language) || !protocol.languages.includes(body.language)) {
      return refused('Choose one of the study\'s languages to try it in.');
    }
    const language = body.language;
    const minutes = body.minutesSinceStart;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
      return refused('This request is malformed.');
    }
    let turns: PromptTurn[];
    try {
      turns = validatePracticeTurns(body.turns);
    } catch {
      return refused('This request is malformed.');
    }
    if (renderTurns(turns).length > MODEL_INPUT_CHARS) {
      return refused('This practice interview has reached its length limit. Start it again to keep trying.', 413);
    }

    const store = gated.context.store;
    const readiness = await store.readiness();
    if (readiness.status === 'unavailable') {
      return NextResponse.json({ error: 'Study storage is temporarily unavailable.', retryable: true }, { status: 503 });
    }
    const held = mapReadinessHold(readiness, PAID_CALL_STATES, ROUTE);
    if (held) return held;

    // An opening is a restart: it is charged as a preview greeting, which allows more.
    const budgetLimited = await researcherAiBudgetResponse(request, turns.length === 0 ? 'greeting' : 'interview', store, ROUTE);
    if (budgetLimited) return budgetLimited;

    let adapter;
    try {
      adapter = providerFor(protocol.models.interview, providerKeysFromContext(gated.context));
    } catch {
      return NextResponse.json({ error: 'AI provider is not configured on the server.' }, { status: 502 });
    }

    try {
      const { value, execution } = await interviewerTurn(adapter, { protocol, language, turns, minutesSinceConsent: minutes });
      return noStoreJson({ reply: value, execution });
    } catch (providerError) {
      return providerErrorResponse(providerError);
    }
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: ROUTE,
      method: 'POST',
      status: 500,
      requestId: createRequestId(request.headers.get('x-request-id')),
    }, error);
    return NextResponse.json({ error: 'Failed to try the draft' }, { status: 500 });
  }
}
