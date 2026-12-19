// POST /p/api/turn - the opening, one answer, or "Ask again". The store keeps
// the answer before any model call, makes the one call itself and replies when
// the interviewer's turn is recorded, or the call failed or may have run. An
// answer may carry an ephemeral prototype snapshot validated here and never stored.

export const dynamic = 'force-dynamic';

import { readBoundedJsonObject } from '@/lib/requestBody';
import { validateStimulusMilestoneEvents, type StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import { validateStimulusImage, type StimulusImage } from '@/lib/stimulus/image';
import type { TurnRequest } from '@/lib/storage/methods';
import type { TurnBody } from '@/services/participantApi';
import { budgetFor, isShared, malformed, noSession, participantRoute, participantSession, replied, sharedResponse, shown } from '../participant';

const ROUTE = '/p/api/turn';
/** Fits a <=256 KiB base64 prototype snapshot, a 20,000-char answer and milestones in JSON. */
const MAX_BODY_BYTES = 524_288;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

function turnRequest(body: Record<string, unknown>): TurnRequest | null {
  const isId = (value: unknown): value is string => typeof value === 'string' && REQUEST_ID.test(value);
  if (body.kind === 'opening') return { kind: 'opening' };
  if (body.kind === 'answer' && isId(body.messageId) && typeof body.text === 'string' && body.text.trim() !== '') {
    let stimulusEvents: StimulusMilestoneEvent[] | undefined;
    if (body.stimulusEvents !== undefined) {
      const parsedEvents = validateStimulusMilestoneEvents(body.stimulusEvents);
      if (!parsedEvents) return null;
      stimulusEvents = parsedEvents;
    }
    let stimulusImage: StimulusImage | undefined;
    if (body.stimulusImage !== undefined) {
      const parsedImage = validateStimulusImage(body.stimulusImage);
      if (!parsedImage) return null;
      stimulusImage = parsedImage;
    }
    return {
      kind: 'answer',
      messageId: body.messageId,
      text: body.text,
      ...(stimulusEvents && stimulusEvents.length > 0 ? { stimulusEvents } : {}),
      ...(stimulusImage ? { stimulusImage } : {}),
    };
  }
  if (body.kind === 'ask-again' && Number.isSafeInteger(body.forSeq) && (body.forSeq as number) >= 0 && isId(body.requestId)) {
    return { kind: 'ask-again', forSeq: body.forSeq as number, requestId: body.requestId };
  }
  return null;
}

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const body = await readBoundedJsonObject(request, MAX_BODY_BYTES);
    if (!body.ok) return body.status === 413 ? replied<TurnBody>({ status: 'too-long' }, HTTP) : malformed();
    const turn = turnRequest(body.value);
    if (!turn) return malformed();

    // Asking again before there is any turn is asking for the opening.
    const opening = turn.kind === 'opening' || (turn.kind === 'ask-again' && turn.forSeq === 0);
    const reply = await methods.beginTurn({
      sessionDigest: session.digest,
      request: turn,
      budget: budgetFor(session, opening ? 'greeting' : 'interview'),
      now: Date.now(),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    return replied<TurnBody>('turns' in reply ? { ...reply, turns: shown(reply.turns) } : reply, HTTP);
  });
}

const HTTP = {
  recorded: 200,
  replay: 200,
  'input-full': 200,
  pending: 202,
  'not-found': 404,
  conflict: 409,
  ended: 410,
  'too-long': 413,
  limited: 429,
  failed: 502,
  uncertain: 504,
  'no-session': 401,
} as const;
