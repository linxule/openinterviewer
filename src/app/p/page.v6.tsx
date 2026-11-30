'use client';

// The 6.0 page of a participant link, /p/<code>, beside the 5.x one until the
// switch-over renames this file to page.tsx (it is not a route under this
// name). next.config.js rewrites every link to the static /p route, so the
// client router's state never holds the code; it is read from the address.

import { useSyncExternalStore } from 'react';
import { Entry } from '@/components/participant/Entry';
import { participantLinkCode } from '@/lib/participantLinkPath';
import { participantApi } from '@/services/participantApi';

const never = () => () => {};

export default function ParticipantLinkPage() {
  // The address is known in the browser only: the server renders the empty sheet.
  const code = useSyncExternalStore(never, () => participantLinkCode(window.location.pathname) ?? '', () => null);
  if (code === null) return <main className="min-h-dvh bg-paper-0" />;
  // A document load, so nothing of the link's page is left in memory or in the router.
  return <Entry api={participantApi} code={code} open={(handle) => window.location.replace(`/p/interview#${handle}`)} />;
}
