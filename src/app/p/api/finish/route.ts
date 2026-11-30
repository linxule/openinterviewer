// POST /p/api/finish - the participant's Finish: the interview is complete and
// kept. It needs no model call.

export const dynamic = 'force-dynamic';

import type { FinishBody } from '@/services/participantApi';
import { isShared, noSession, participantRoute, participantSession, replied, sharedResponse } from '../participant';

const ROUTE = '/p/api/finish';

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const reply = await methods.finishSession({ sessionDigest: session.digest, now: Date.now() });
    return isShared(reply) ? sharedResponse(ROUTE, reply) : replied<FinishBody>(reply, HTTP);
  });
}

const HTTP = { finished: 200, 'already-ended': 200, 'not-found': 404, 'no-session': 401 } as const;
