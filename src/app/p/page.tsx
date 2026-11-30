'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStore } from '@/store';
import { StudyConfig } from '@/types';
import { Verbatim } from '@/components/ui';
import { leaveLinkPage } from '@/lib/participantLinkHandover';
import { participantLinkCode } from '@/lib/participantLinkPath';
import { browserMessages } from '@/lib/i18n/useParticipantLanguage';
import { messagesFor } from '@/lib/i18n/messages';
import { linkRefusalCode, type LinkRefusalCode } from '@/lib/linkRefusal';

/**
 * Resolves a participant link and hands over to `/consent`. It never renders
 * an interview step itself: a step shown here while the route change is still
 * in flight would be replaced by the destination page's own copy, discarding
 * whatever the participant had typed and repeating its mount-time requests.
 *
 * The link code must not leave this page in a request header: request
 * headers reach live Worker logs, where only the URL is redacted. The
 * document is served with `Referrer-Policy: no-referrer` (next.config.js,
 * ./layout.tsx), the exchange fetch sets it again, and this route is reached
 * by a rewrite of /p/<code> (next.config.js), so the client router's state (sent
 * in its `Next-Url` and `Next-Router-State-Tree` headers) holds no code. The
 * code is read from the address bar instead of route parameters. The
 * hand-over is a document navigation where the session survives one in
 * sessionStorage (src/store.ts), and the client router otherwise
 * (src/lib/participantLinkHandover.ts).
 */
export default function ParticipantPage() {
  const router = useRouter();

  const beginParticipantSession = useStore((state) => state.beginParticipantSession);

  // A refusal of the link itself asks the participant to check it; any other error is one plain message.
  const [error, setError] = useState<{ message: string; checkLink: boolean } | null>(null);
  // No study yet, so the browser's language when it is one the app offers;
  // chosen after mount so the server and first client render agree.
  const [copy, setCopy] = useState(() => messagesFor('en').link);
  useEffect(() => { setCopy(browserMessages().link); }, []);

  // Resolve the opaque link code and establish a cookie-backed participant session.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    const linkCode = participantLinkCode(window.location.pathname);
    const text = browserMessages().link;
    const loadStudyFromLink = async () => {
      if (!linkCode) {
        setError({ message: text.noCode, checkLink: true });
        return;
      }

      try {
        const response = await fetch(`/api/generate-link?token=${encodeURIComponent(linkCode)}`, {
          referrerPolicy: 'no-referrer',
        });
        const result = await response.json();
        if (cancelled) return;

        if (!result.valid || !result.data) {
          const refusal = linkRefusalCode(result.code);
          const messages: Record<LinkRefusalCode, string> = { held: text.held, closed: text.closed, invalid: text.invalid };
          setError({ message: messages[refusal], checkLink: refusal === 'invalid' });
          return;
        }

        const resolvedLink = result.data as {
          studyConfig: StudyConfig;
          sessionHandle?: string;
        };
        if (!resolvedLink.sessionHandle) {
          setError({ message: text.noSession, checkLink: true });
          return;
        }
        beginParticipantSession(resolvedLink.studyConfig, resolvedLink.sessionHandle);
        // Stay on the loading view until /consent replaces this document.
        leaveLinkPage(resolvedLink.sessionHandle, (href) => router.replace(href));
      } catch (err) {
        if (cancelled) return;
        console.error('Error loading study from participant link:', err);
        setError({ message: text.loadFailed, checkLink: true });
      }
    };

    loadStudyFromLink();
    return () => { cancelled = true; };
  }, [beginParticipantSession, router]);

  if (error) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-paper-0 px-4 py-12">
        <div className="w-full max-w-measure">
          <Verbatim as="h1" className="text-[28px] font-normal leading-[36px] text-ink-900">
            {copy.unableTitle}
          </Verbatim>
          <p className="mt-4 font-sans text-[15px] text-ink-700">{error.message}</p>
          {error.checkLink && (
            <p className="mt-2 font-sans text-[13px] text-ink-500">
              {copy.checkLink}
            </p>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper-0 px-4 py-12">
      <div className="w-full max-w-measure">
        <p role="status" className="font-sans text-[15px] text-ink-500">{copy.loading}</p>
      </div>
    </main>
  );
}
