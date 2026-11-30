// POST /p/api/leave - the participant's "Leave and delete": their turns are
// deleted at once and no interview is kept.

export const dynamic = 'force-dynamic';

import type { LeaveBody } from '@/services/participantApi';
import { isShared, noSession, participantRoute, participantSession, replied, sharedResponse } from '../participant';

const ROUTE = '/p/api/leave';

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const reply = await methods.leaveSession({ sessionDigest: session.digest, now: Date.now() });
    return isShared(reply) ? sharedResponse(ROUTE, reply) : replied<LeaveBody>(reply, HTTP);
  });
}

const HTTP = { deleted: 200, 'already-ended': 200, 'not-found': 404, 'no-session': 401 } as const;
