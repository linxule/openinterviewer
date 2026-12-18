// GET /p/api/stimulus?id=<stimulusId> - serves the HTML prototype attached to
// the exact study version this participant session consented under. Requires
// both the HttpOnly session cookie and the tab's participant session selector
// header so parallel tabs remain isolated.

export const dynamic = 'force-dynamic';

import type { StimulusBody } from '@/services/participantApi';
import { isShared, malformed, noSession, participantRoute, participantSession, replied, sharedResponse } from '../participant';

const ROUTE = '/p/api/stimulus';
const STIMULUS_ID = /^[A-Za-z0-9_-]{1,200}$/;

export function GET(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    const session = await participantSession(request);
    if (!session) return noSession();
    const stimulusId = new URL(request.url).searchParams.get('id') ?? '';
    if (!STIMULUS_ID.test(stimulusId)) return malformed();
    const reply = await methods.readParticipantStimulus({
      sessionDigest: session.digest,
      stimulusId,
      now: Date.now(),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    return replied<StimulusBody>(reply, HTTP);
  });
}

const HTTP = { found: 200, 'not-found': 404, 'no-session': 401 } as const;
