'use client';

// The participant link entry page (/p/<code>). next.config.js rewrites every
// 43-character link code to the static /p route so the client router's state
// never holds the code; it is read from the browser's address.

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
