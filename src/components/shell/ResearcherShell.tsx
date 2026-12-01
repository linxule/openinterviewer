'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { FirstVisitNamePrompt } from '@/components/people/FirstVisitName';
import { usePeoplePort } from '@/components/people/port';
import { S as PeopleStrings } from '@/components/people/strings';
import { Button, Field, NightToggle, Page, ResearcherScope, Sheet, Wordmark, useFocusNext } from '@/components/ui';
import { cn } from '@/lib/cn';
import { MAX_PERSON_NAME_CHARS, type Person } from '@/lib/people/types';
import { MeProvider, useMe } from './me';
import { useSignOut } from './notices';
import { S } from './strings';

/**
 * Every researcher page: the one element Night reaches, a bar across the top,
 * and the page. The bar holds the places above a study (the list of studies
 * under the product's name; Installation for an installation owner), who is
 * signed in (opening the account menu), and Night. A study's own places are in
 * its frame.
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
          <Page className="py-7 lg:py-10">
            <FirstVisitNamePrompt />
            {children}
          </Page>
        </main>
      </MeProvider>
    </ResearcherScope>
  );
}

function TopBar() {
  const pathname = usePathname();
  const { me, reload, signedOut } = useMe();
  const { signOut, failed, logoutUrl } = useSignOut();
  const [accountOpen, setAccountOpen] = useState(false);

  const accountButtonRef = useRef<HTMLButtonElement>(null);
  const accountInputRef = useRef<HTMLInputElement>(null);
  const focusNext = useFocusNext((to: 'account-input' | 'account-trigger') =>
    to === 'account-input' ? accountInputRef.current : accountButtonRef.current,
  );

  const person = me.status === 'person' ? me.person : null;
  const unknownEmail = me.status === 'unknown' ? me.email : null;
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
    <header className="font-sans">
      <Page className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 py-2">
        <nav aria-label={S.places} className="flex items-center gap-x-6">
          <Link
            href="/studies"
            aria-label={S.product}
            aria-current={pathname === '/studies' ? 'page' : undefined}
            className="flex min-h-11 items-center md:min-h-10"
          >
            <Wordmark />
          </Link>
          {person?.installationOwner ? place('/installation', S.installation, 'text-meta font-semibold text-ink-500 hover:text-ink-900') : null}
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-x-4 text-meta text-ink-500">
          {failed ? (
            <span role="status" className="text-error">{S.signOutFailed}</span>
          ) : person ? (
            <Button
              ref={accountButtonRef}
              type="button"
              variant="text"
              aria-expanded={accountOpen}
              aria-controls="researcher-account-menu"
              className="min-w-0 truncate md:min-h-8"
              onClick={() => {
                const next = !accountOpen;
                if (next) focusNext('account-input');
                setAccountOpen(next);
              }}
            >
              {person.name ?? person.email}
            </Button>
          ) : unknownEmail ? (
            <span className="min-w-0 truncate">{unknownEmail}</span>
          ) : null}
          {me.status === 'signed-out' ? null : logoutUrl ? (
            <a
              href={logoutUrl}
              className="inline-flex min-h-11 shrink-0 items-center px-1 font-sans text-meta font-semibold text-action underline-offset-4 hover:underline md:min-h-8"
            >
              {S.signOut}
            </a>
          ) : (
            <Button type="button" variant="text" className="shrink-0 md:min-h-8" onClick={() => void signOut('/studies')}>
              {S.signOut}
            </Button>
          )}
          <NightToggle className="shrink-0" />
        </div>
      </Page>
      {accountOpen && person ? (
        <AccountMenu
          person={person}
          inputRef={accountInputRef}
          logoutUrl={logoutUrl}
          onSignOut={() => void signOut('/studies')}
          onSaved={reload}
          onSignedOut={signedOut}
          onClose={() => {
            focusNext('account-trigger');
            setAccountOpen(false);
          }}
        />
      ) : null}
    </header>
  );
}

function AccountMenu({
  person,
  inputRef,
  logoutUrl,
  onSignOut,
  onSaved,
  onSignedOut,
  onClose,
}: {
  person: Person;
  inputRef: React.RefObject<HTMLInputElement | null>;
  logoutUrl: string | null;
  onSignOut: () => void;
  onSaved: () => void;
  onSignedOut: () => void;
  onClose: () => void;
}) {
  const people = usePeoplePort();
  const [name, setName] = useState(person.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);

  const nameFieldId = useId();
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const focusNext = useFocusNext((to: 'outcome') => (to === 'outcome' ? outcomeRef.current : null));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    const reply = await people.setName({ name: trimmed });
    setBusy(false);
    if (reply.status === 'signed-out') {
      onSignedOut();
      return;
    }
    if (reply.status !== 'saved') {
      setError(
        reply.status === 'invalid'
          ? PeopleStrings.errors.invalidName
          : reply.status === 'held'
            ? PeopleStrings.errors.held
            : PeopleStrings.errors.unavailable,
      );
      return;
    }
    focusNext('outcome');
    setOutcome(PeopleStrings.account.savedName(trimmed));
    onSaved();
  };

  return (
    <Sheet id="researcher-account-menu" role="region" aria-label={PeopleStrings.account.menuLabel} className="border-t border-ink-300 py-4">
      <Page className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <p className="text-meta text-ink-700">{PeopleStrings.account.signedInAs(person.email)}</p>
          <div className="flex flex-wrap items-center gap-4 text-meta">
            {person.installationOwner ? (
              <Link
                href="/installation"
                onClick={onClose}
                className="font-semibold text-action underline decoration-1 underline-offset-4 hover:decoration-2"
              >
                {S.installation}
              </Link>
            ) : null}
            {logoutUrl ? (
              <a
                href={logoutUrl}
                className="font-semibold text-action underline decoration-1 underline-offset-4 hover:decoration-2"
              >
                {S.signOut}
              </a>
            ) : (
              <Button type="button" variant="text" onClick={onSignOut}>
                {S.signOut}
              </Button>
            )}
            <Button type="button" variant="text" onClick={onClose}>
              {PeopleStrings.account.close}
            </Button>
          </div>
        </div>
        <form onSubmit={(event) => void save(event)} className="flex max-w-measure flex-wrap items-end gap-3">
          <Field label={PeopleStrings.account.nameLabel} htmlFor={nameFieldId} error={error ?? undefined} className="min-w-56 flex-1">
            <input
              ref={inputRef}
              type="text"
              value={name}
              maxLength={MAX_PERSON_NAME_CHARS}
              autoComplete="name"
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
                setOutcome(null);
              }}
            />
          </Field>
          <Button type="submit" variant="quiet" disabled={name.trim() === '' || busy}>
            {busy ? PeopleStrings.account.savingName : PeopleStrings.account.saveName}
          </Button>
        </form>
        {outcome ? (
          <p ref={outcomeRef} tabIndex={-1} className="text-meta font-semibold text-ink-900">
            {outcome}
          </p>
        ) : null}
      </Page>
    </Sheet>
  );
}
