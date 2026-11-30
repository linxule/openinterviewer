// GET /p/api/state - what is true of the session now: its turns, a call still
// running, a call that may have run, or how it ended. The page reads it on
// load, after a request that got no answer, and while the interviewer replies.

export const dynamic = 'force-dynamic';

import { shortInterviewId } from '@/lib/interviewId';
import type { StateBody } from '@/services/participantApi';
import { isShared, noSession, participantRoute, participantSession, replied, sharedResponse, shown } from '../participant';

const ROUTE = '/p/api/state';

export function GET(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const reply = await methods.sessionState({ sessionDigest: session.digest, now: Date.now() });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    if (reply.status === 'open') return replied<StateBody>({ ...reply, turns: shown(reply.turns) }, HTTP);
    if (reply.status === 'not-found') return replied<StateBody>(reply, HTTP);
    const { interviewId, ...ended } = reply;
    return replied<StateBody>({ ...ended, reference: interviewId === null ? null : shortInterviewId(interviewId) }, HTTP);
  });
}

const HTTP = { open: 200, ended: 200, 'not-found': 404, 'no-session': 401 } as const;
