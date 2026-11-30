'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button, NightToggle, Page, ResearcherScope } from '@/components/ui';
import { cn } from '@/lib/cn';
import { MeProvider, useMe } from './me';
import { useSignOut } from './notices';
import { S } from './strings';

/**
 * Every researcher page: the one element Night reaches, a bar across the top,
 * and the page. The bar holds the places above a study (the list of studies
 * under the product's name; Installation for an installation owner), who is
 * signed in, and Night. A study's own places are in its frame.
 */
export default function ResearcherShell({ children }: { children: ReactNode }) {
  return (
    <ResearcherScope>
      <MeProvider>
        <a
          href="#researcher-main"
          className="sr-only font-sans text-body text-action focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-sm focus:bg-paper-1 focus:px-3 focus:py-2"
        >
          {S.skip}
        </a>
        <TopBar />
        <main id="researcher-main">
          <Page className="py-7 lg:py-10">{children}</Page>
        </main>
      </MeProvider>
    </ResearcherScope>
  );
}

function TopBar() {
  const pathname = usePathname();
  const { me } = useMe();
  const { signOut, failed } = useSignOut();
  const person = me.status === 'person' ? me.person : null;
  const account = person ? person.name ?? person.email : me.status === 'unknown' ? me.email : null;
  const place = (href: string, label: string, className: string) => (
    <Link
      href={href}
      aria-current={pathname === href ? 'page' : undefined}
      className={cn('flex min-h-11 items-center underline-offset-4 hover:underline md:min-h-10', className)}
    >
      {label}
    </Link>
  );

  return (
    <header className="border-b border-ink-300 font-sans">
      <Page className="flex flex-wrap items-center justify-between gap-x-6">
        <nav aria-label={S.places} className="flex items-center gap-x-6">
          {place('/studies', S.product, 'text-body font-semibold text-ink-900')}
          {person?.installationOwner ? place('/installation', S.installation, 'text-meta text-ink-500 hover:text-ink-900') : null}
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-x-4 text-meta text-ink-500">
          {failed ? (
            <span role="status" className="text-error">{S.signOutFailed}</span>
          ) : account ? (
            <span className="min-w-0 truncate">{account}</span>
          ) : null}
          {me.status === 'signed-out' ? null : (
            <Button type="button" variant="text" className="shrink-0 md:min-h-8" onClick={() => void signOut('/studies')}>
              {S.signOut}
            </Button>
          )}
          <NightToggle className="shrink-0" />
        </div>
      </Page>
    </header>
  );
}
