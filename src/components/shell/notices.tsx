'use client';

// What a researcher reads when a page cannot show what they asked for: one
// notice, in words, with what they can do about it.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Notice, PageHeading } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { MeState } from './me';
import { endSignIn, signInHref, useAccessLogoutUrl } from './session';
import { S } from './strings';

/** This page's address with its query, for coming back after signing in. */
const here = () => window.location.pathname + window.location.search;

const LOGOUT_LINK_CLASS =
  'inline-flex min-h-11 items-center justify-center border-2 border-ink-900 px-5 font-sans text-body font-semibold text-ink-900 transition-colors hover:bg-ink-900 hover:text-paper-1 md:min-h-10';

/** Signing out, and whether the last try went through. `returnTo` is where the next sign-in lands. */
export function useSignOut() {
  const router = useRouter();
  const logoutUrl = useAccessLogoutUrl();
  const [failed, setFailed] = useState(false);
  const signOut = async (returnTo: string) => {
    if (logoutUrl) {
      window.location.assign(logoutUrl);
      return;
    }
    if (await endSignIn()) router.push(signInHref(returnTo));
    else setFailed(true);
  };
  return { signOut, failed, logoutUrl };
}

export type Blocking =
  | { status: 'signed-out' }
  /** Signed in, with no project that would show anything here. */
  | { status: 'no-project'; email: string }
  /** Nothing at this address is open to the person; `words` say so without saying what, if anything, is there. */
  | { status: 'not-open'; words: string }
  | { status: 'not-available'; onRetry: () => void }
  | { status: 'not-loaded'; words: string; onRetry: () => void };

/** Why a page that needs a signed-in person cannot show yet; null once the person is known. */
export function blockingMe(me: Exclude<MeState, { status: 'loading' | 'person' }>, reload: () => void, notLoaded: string): Blocking {
  switch (me.status) {
    case 'signed-out':
      return { status: 'signed-out' };
    case 'unknown':
      return { status: 'no-project', email: me.email };
    case 'held':
      return { status: 'not-available', onRetry: reload };
    default:
      return { status: 'not-loaded', words: notLoaded, onRetry: reload };
  }
}

export function Loading({ className }: { className?: string }) {
  return <p className={cn('font-sans text-body text-ink-500', className)}>{S.loading}</p>;
}

/** A page that cannot show what was asked for: its heading, which takes focus, then why. */
export function Stopped({ heading, why }: { heading: string; why: Blocking }) {
  return (
    <>
      <PageHeading title={heading} />
      <Blocked why={why} />
    </>
  );
}

export function Blocked({ why }: { why: Blocking }) {
  const router = useRouter();
  const { signOut, failed, logoutUrl } = useSignOut();
  const another = logoutUrl ? (
    <a href={logoutUrl} className={LOGOUT_LINK_CLASS}>
      {S.signOut}
    </a>
  ) : (
    <>
      <Button type="button" onClick={() => void signOut(here())}>{S.useAnotherAccount}</Button>
      {failed ? <span role="status" className="font-sans text-meta text-error">{S.signOutFailed}</span> : null}
    </>
  );
  const again = (onRetry: () => void) => <Button type="button" onClick={onRetry}>{S.tryAgain}</Button>;

  switch (why.status) {
    case 'signed-out':
      return (
        <Notice className="mt-7" actions={<Button type="button" variant="primary" onClick={() => router.push(signInHref(here()))}>{S.signIn}</Button>}>
          {S.signedOut}
        </Notice>
      );
    case 'no-project':
      return <Notice className="mt-7" actions={another}>{S.noProject(why.email)}</Notice>;
    case 'not-open':
      return (
        <Notice className="mt-7" actions={<><Button type="button" onClick={() => router.push('/studies')}>{S.studies}</Button>{another}</>}>
          {why.words}
        </Notice>
      );
    case 'not-available':
      return <Notice className="mt-7" actions={again(why.onRetry)}>{S.notAvailable}</Notice>;
    case 'not-loaded':
      return <Notice tone="error" className="mt-7" actions={again(why.onRetry)}>{why.words}</Notice>;
  }
}
