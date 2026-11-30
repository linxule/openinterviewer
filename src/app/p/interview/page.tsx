'use client';

// /p/interview#<handle> - the interview of the session the handle selects.
// The handle is not a credential (the session's cookie is, and it is HttpOnly);
// it is in the fragment so a reload and a second tab find the same session
// without anything kept in the browser, and so it is never sent in a request line.

import { useSyncExternalStore } from 'react';
import { Interview } from '@/components/participant/Interview';
import { participantApi } from '@/services/participantApi';

const never = () => () => {};

export default function InterviewPage() {
  // The fragment is known in the browser only: the server renders the empty sheet.
  const handle = useSyncExternalStore(never, () => window.location.hash.slice(1), () => null);
  if (handle === null) return <main className="min-h-dvh bg-paper-0" />;
  return <Interview api={participantApi} handle={handle} />;
}
