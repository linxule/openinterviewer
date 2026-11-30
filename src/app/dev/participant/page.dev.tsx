'use client';

// Development only: every screen of the participant's pages on a synthetic
// study and a scripted store, for people to look at and for the screenshot
// script. `?screen=<name>&lang=en|fr`; with no screen, the list of them.
// `walk` is the whole way through: the link, the consent page, an interview
// of three answers and its ending. No model is called and nothing is stored.

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { Entry } from '@/components/participant/Entry';
import { Interview } from '@/components/participant/Interview';
import { HANDLE, scriptedApi, scriptedLink, screenFor, SCREENS, type ScreenName } from './fixtures';

const nothing = scriptedLink({ status: 'not-found' });

function Screen({ name, language }: { name: ScreenName; language: 'en' | 'fr' }) {
  const screen = useMemo(() => {
    // The link's page takes the browser's language: here the address says which.
    Object.defineProperty(navigator, 'languages', { configurable: true, get: () => [language] });
    return screenFor(name, language);
  }, [name, language]);
  const [interviewing, setInterviewing] = useState(screen.page === 'interview');
  const api = scriptedApi(screen.page === 'link' ? screen.link : nothing, screen.session);
  return interviewing
    ? <Interview api={api} handle={HANDLE} />
    : <Entry api={api} code="a-synthetic-link-code" open={() => setInterviewing(true)} />;
}

function DevParticipant() {
  const params = useSearchParams();
  const name = params.get('screen');
  const language = params.get('lang') === 'fr' ? 'fr' : 'en';
  if (name && (SCREENS as readonly string[]).includes(name)) {
    return <Screen key={`${name}-${language}`} name={name as ScreenName} language={language} />;
  }
  return (
    <main className="mx-auto min-h-dvh max-w-measure bg-paper-0 px-4 py-10 font-sans text-body text-ink-700">
      <h1 className="text-title text-ink-900">The participant’s pages</h1>
      <p className="mt-2">Each screen on a synthetic study and a scripted store. Some states need one act (send an answer, press Finish).</p>
      <ul className="mt-6 space-y-1">
        {SCREENS.map((screen) => (
          <li key={screen}>
            {screen}{' · '}
            <Link className="text-action underline-offset-4 hover:underline" href={`?screen=${screen}&lang=en`}>English</Link>{' · '}
            <Link className="text-action underline-offset-4 hover:underline" href={`?screen=${screen}&lang=fr`}>Français</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DevParticipant />
    </Suspense>
  );
}
