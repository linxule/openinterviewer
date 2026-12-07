'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useMe } from '@/components/shell/me';
import { Button, Field, Outcome, Sheet, useFocusNext } from '@/components/ui';
import { MAX_PERSON_NAME_CHARS } from '@/lib/people/types';
import { usePeoplePort } from './port';
import { S } from './strings';

function nameFailure(status: 'forbidden' | 'not-found' | 'held' | 'unavailable' | 'invalid' | 'ambiguous'): string {
  switch (status) {
    case 'invalid':
      return S.errors.invalidName;
    case 'forbidden':
    case 'not-found':
      return S.errors.forbidden;
    case 'held':
      return S.errors.held;
    case 'ambiguous':
      return S.errors.ambiguous;
    case 'unavailable':
      return S.errors.unavailable;
  }
}

/**
 * First-visit display name prompt for signed-in members (`person.name === null`
 * and either in at least one project or an installation owner). Never shown to
 * non-members or unknown emails.
 */
export function FirstVisitNamePrompt() {
  const { me, reload, signedOut } = useMe();
  const people = usePeoplePort();
  const [dismissed, setDismissed] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOutcome, setSavedOutcome] = useState<string | null>(null);

  const inputId = useId();
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // A failure is read from the field it is about: the control is described by it.
  const focusNext = useFocusNext((to: 'outcome' | 'input' | 'heading') => {
    if (to === 'outcome') return outcomeRef.current;
    if (to === 'input') return inputRef.current;
    return document.querySelector<HTMLElement>('main h1');
  });

  const isEligibleMember =
    me.status === 'person'
    && (me.memberships.length > 0 || me.person.installationOwner);
  const needsName = isEligibleMember && me.person.name === null;

  if (dismissed || (!needsName && savedOutcome === null)) {
    return null;
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    const reply = await people.setName({ name: trimmed });
    setBusy(false);
    if (reply.status === 'signed-out') {
      signedOut();
      return;
    }
    if (reply.status !== 'saved') {
      setError(nameFailure(reply.status));
      focusNext('input');
      return;
    }
    focusNext('outcome');
    setSavedOutcome(S.firstVisit.saved(trimmed));
    reload();
  };

  if (savedOutcome) {
    return (
      <Sheet className="mb-8 max-w-measure px-4 py-4">
        <section
          aria-label={S.firstVisit.heading}
          className="border-l-[6px] border-ink-900 py-1 pl-4 font-sans motion-safe:animate-settle"
        >
          <Outcome ref={outcomeRef}>
            {savedOutcome}
          </Outcome>
          <div className="mt-3">
            <Button
              type="button"
              variant="quiet"
              onClick={() => {
                focusNext('heading');
                setSavedOutcome(null);
                setDismissed(true);
              }}
            >
              {S.people.done}
            </Button>
          </div>
        </section>
      </Sheet>
    );
  }

  return (
    <Sheet className="mb-8 max-w-measure px-4 py-4">
      <section
        aria-labelledby={`${inputId}-title`}
        className="border-l-[6px] border-ink-900 py-1 pl-4 font-sans motion-safe:animate-settle"
      >
        <p id={`${inputId}-title`} className="text-heading font-bold text-ink-900">
          {S.firstVisit.heading}
        </p>
        <p className="mt-1 text-body text-ink-700">{S.firstVisit.intro}</p>
        <form onSubmit={(event) => void submit(event)} className="mt-4 space-y-3">
          <Field label={S.firstVisit.nameLabel} htmlFor={inputId} error={error ?? undefined}>
            <input
              ref={inputRef}
              type="text"
              value={name}
              maxLength={MAX_PERSON_NAME_CHARS}
              autoComplete="name"
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={name.trim() === ''} pending={busy && S.firstVisit.saving}>
              {S.firstVisit.save}
            </Button>
            <Button
              type="button"
              variant="quiet"
              disabled={busy}
              onClick={() => {
                focusNext('heading');
                setDismissed(true);
              }}
            >
              {S.firstVisit.skip}
            </Button>
          </div>
        </form>
      </section>
    </Sheet>
  );
}
