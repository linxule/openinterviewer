'use client';

// What a researcher reads when a page cannot show what they asked for: one
// notice, in words, with what they can do about it.

import { usePathname, useRouter } from 'next/navigation';
import { Button, Notice, PageHeading, QUIET_LINK } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { MeState } from './me';
import { useAccessLogoutUrl, useSignIn } from './session';
import { S } from './strings';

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
  const pathname = usePathname() || '/studies';
  const logoutUrl = useAccessLogoutUrl();
  const signIn = useSignIn();
  const returnTo = () => pathname + (typeof window === 'undefined' ? '' : window.location.search);
  const another = logoutUrl ? (
    <a href={logoutUrl} className={QUIET_LINK}>
      {S.useAnotherAccount}
    </a>
  ) : null;
  const again = (onRetry: () => void) => <Button type="button" onClick={onRetry}>{S.tryAgain}</Button>;

  switch (why.status) {
    case 'signed-out':
      return (
        <Notice className="mt-7" actions={<Button type="button" variant="primary" onClick={() => signIn(returnTo())}>{S.signIn}</Button>}>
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
