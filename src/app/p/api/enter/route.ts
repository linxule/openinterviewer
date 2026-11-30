// POST /p/api/enter { code } - a participant link's consent page, in each of
// the study's languages, with a signed offer of the version it shows. When
// this browser holds the cookie of a session still open on the link, the reply
// also names it, so the page can offer to continue.

export const dynamic = 'force-dynamic';

import { readBoundedJsonObject } from '@/lib/requestBody';
import type { EnterBody } from '@/services/participantApi';
import { isShared, malformed, participantRoute, presentedSessions, replied, sharedResponse, signOffer } from '../participant';

const ROUTE = '/p/api/enter';
const MAX_BODY_BYTES = 1024;

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const body = await readBoundedJsonObject(request, MAX_BODY_BYTES);
    if (!body.ok || typeof body.value.code !== 'string') return malformed();

    const presented = await presentedSessions(request);
    const reply = await methods.enterLink({
      code: body.value.code,
      now: Date.now(),
      presentedSessions: presented.map((session) => session.digest),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    if (reply.status !== 'offered') return replied<EnterBody>(reply, HTTP);

    const { linkId, studyId, revision, ground, languages, page, resumable, closed } = reply;
    const open = resumable && presented.find((session) => session.digest === resumable.sessionDigest);
    return replied<EnterBody>({
      status: 'offered',
      offer: await signOffer({ sessionId: crypto.randomUUID(), linkId, studyId, revision, languages }),
      ground,
      languages,
      page,
      ...(open ? { resumable: { handle: open.handle, startedAt: resumable.startedAt } } : {}),
      ...(closed ? { closed } : {}),
    }, HTTP);
  });
}

const HTTP = { offered: 200, 'not-found': 404, expired: 410, revoked: 410, paused: 409 } as const;
