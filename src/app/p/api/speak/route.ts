// POST /p/api/speak - spoken audio for one interviewer turn of an open
// participant session. The request carries only `turnSeq`; the store admits
// the turn (interviewerVoice is offered, budgets allow) and supplies its stored
// text and language, so a participant can never make the server speak arbitrary
// text. Audio is synthesized once over AI Gateway and never stored or logged.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { noStoreJson } from '@/lib/noStoreJson';
import { readBoundedJsonObject } from '@/lib/requestBody';
import { logRequestEvent } from '@/lib/requestLog';
import { speechKeysFromEnv, speechSynthesisAvailable, synthesizeSpeech } from '@/lib/speech/synthesizeSpeech';
import { budgetFor, isShared, malformed, noSession, participantRoute, participantSession, replied, sharedResponse } from '../participant';

const ROUTE = '/p/api/speak';
const MAX_BODY_BYTES = 1_024;

const refusal = (http: number, status: 'speech-unavailable' | 'speech-failed' | 'too-long') => noStoreJson({ status }, http);

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const body = await readBoundedJsonObject(request, MAX_BODY_BYTES);
    if (!body.ok) return body.status === 413 ? refusal(413, 'too-long') : malformed();
    const turnSeq = body.value.turnSeq;
    if (typeof turnSeq !== 'number' || !Number.isSafeInteger(turnSeq) || turnSeq <= 0) return malformed();

    const keys = speechKeysFromEnv();
    if (!speechSynthesisAvailable(keys)) return refusal(503, 'speech-unavailable');

    const reply = await methods.admitSpeech({
      sessionDigest: session.digest,
      turnSeq,
      budget: budgetFor(session, 'speak'),
      now: Date.now(),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    if (reply.status !== 'admitted') {
      return replied(reply, { 'not-offered': 403, 'not-found': 404, ended: 410, limited: 429 });
    }

    const outcome = await synthesizeSpeech({ text: reply.text, preferredProvider: reply.interviewProvider, keys });
    if (!outcome.ok) {
      logRequestEvent({ event: 'route.failure', route: ROUTE, method: 'POST', reason: outcome.reason });
      return outcome.reason === 'unavailable' ? refusal(503, 'speech-unavailable') : refusal(502, 'speech-failed');
    }
    return new NextResponse(outcome.audioBytes, {
      status: 200,
      headers: { 'Content-Type': outcome.contentType, 'Cache-Control': 'private, no-store' },
    });
  });
}
