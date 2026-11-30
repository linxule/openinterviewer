// POST /p/api/consent { offer, language } - the participant accepts the page
// they were offered. The session starts under the offered version, whatever
// the study's current one is, and its HttpOnly cookie is set. Accepting the
// same offer again is the same session.

export const dynamic = 'force-dynamic';

import { sha256Hex } from '@/lib/digest';
import { isInterviewLanguage } from '@/lib/i18n/languages';
import { readBoundedJsonObject } from '@/lib/requestBody';
import type { ConsentBody } from '@/services/participantApi';
import { budgetFor, isShared, malformed, participantRoute, readOffer, replied, setSessionCookie, sharedResponse } from '../participant';

const ROUTE = '/p/api/consent';
const MAX_BODY_BYTES = 4096;

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const body = await readBoundedJsonObject(request, MAX_BODY_BYTES);
    if (!body.ok) return malformed();
    const offer = await readOffer(body.value.offer);
    if (!offer) return replied<ConsentBody>({ status: 'offer-expired' }, HTTP);
    const language = body.value.language;
    if (!isInterviewLanguage(language) || !offer.languages.includes(language)) return malformed();

    const { sessionId: handle, linkId, studyId, revision } = offer;
    const reply = await methods.startSession({
      sessionDigest: await sha256Hex(handle),
      linkId,
      studyId,
      revision,
      language,
      // A started session is what a link stores: the limits a 5.x save was charged against.
      budget: budgetFor({ handle, studyId, linkId }, 'save'),
      now: Date.now(),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    if (reply.status !== 'started' && reply.status !== 'already-started') return replied<ConsentBody>(reply, HTTP);

    const response = replied<ConsentBody>({ status: 'started', handle, endsBy: reply.session.endsBy }, HTTP);
    await setSessionCookie(response, handle, reply.session);
    return response;
  });
}

const HTTP = { started: 200, paused: 409, 'link-inactive': 410, limited: 429, 'offer-expired': 409 } as const;
