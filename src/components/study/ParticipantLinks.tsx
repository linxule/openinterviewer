'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Choice, ConfirmInPlace, Empty, Field, LinkLine, LinkMade, Time } from '@/components/ui';
import { useAnnounce } from '@/components/protocol/Announcer';
import { cn } from '@/lib/cn';
import type { Collecting } from '@/lib/storage/methods';
import { MAX_LINK_LABEL_CHARS, defaultLinkLabel, type ParticipantLink } from '@/lib/storage/types';
import type { OverviewPort } from './port';
import { S } from './strings';

const DAY = 86_400_000;
const EXPIRY_DAYS = { never: null, '7days': 7, '30days': 30, '90days': 90 } as const;
type Expiry = keyof typeof EXPIRY_DAYS;
const EXPIRY_OPTIONS = (Object.keys(EXPIRY_DAYS) as Expiry[]).map((value) => ({ value, label: S.links.expiry[value] }));

export interface ParticipantLinksProps {
  studyId: string;
  links: ParticipantLink[];
  /** When the links were read: expiry is told against it. */
  readAt: number;
  collecting: Collecting;
  canEdit: boolean;
  port: OverviewPort;
  onMade: (link: ParticipantLink) => void;
  /** Reads the study again after a change the page cannot know the whole of. */
  reread: () => Promise<void>;
}

/**
 * A study's participant links: each one's name and dates, never its address,
 * which is shown once when the link is made. Someone who can edit makes a
 * link and revokes one where it is listed; a reader sees the list.
 */
export function ParticipantLinks({ studyId, links, readAt, collecting, canEdit, port, onMade, reread }: ParticipantLinksProps) {
  const announce = useAnnounce();
  const titleId = useId();
  /** The open form; `fallback` is the name the link gets if the field is left empty. */
  const [form, setForm] = useState<{ fallback: string } | null>(null);
  /** The link just made: the one time its address is on screen. */
  const [made, setMade] = useState<{ link: ParticipantLink; url: string } | null>(null);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState<Expiry>('never');
  const [busy, setBusy] = useState(false);
  /** What the last action came to, where the list alone does not show it. */
  const [said, setSaid] = useState<{ words: string; failed: boolean } | null>(null);
  const makeRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const madeRef = useRef<HTMLDivElement>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  const focusNext = useRef<'make' | 'name' | 'made' | 'said' | null>(null);

  useEffect(() => {
    if (!focusNext.current) return;
    ({ make: makeRef, name: nameRef, made: madeRef, said: saidRef })[focusNext.current].current?.focus();
    focusNext.current = null;
  });

  const start = () => {
    if (collecting === 'paused') {
      setSaid({ words: S.links.whilePaused, failed: true });
      announce(S.links.whilePaused);
      return;
    }
    setSaid(null);
    focusNext.current = 'name';
    setForm({ fallback: defaultLinkLabel(Date.now()) });
  };

  const make = async (event: FormEvent, fallback: string) => {
    event.preventDefault();
    if (busy) return;
    const label = name.trim() || fallback;
    const days = EXPIRY_DAYS[expiry];
    setBusy(true);
    const reply = await port.createLink({ studyId, label, expiresAt: days === null ? null : Date.now() + days * DAY });
    if (reply.status === 'ambiguous') await reread();
    setBusy(false);
    if (reply.status === 'created') {
      onMade(reply.link);
      setName('');
      setExpiry('never');
      setSaid(null);
      setForm(null);
      focusNext.current = 'made';
      setMade({ link: reply.link, url: reply.url });
      return;
    }
    const words = reply.status === 'paused' ? S.links.whilePaused
      : reply.status === 'quota-exceeded' ? S.links.quota
      : reply.status === 'ambiguous' ? S.links.lostReply(label)
      : S.refused[reply.status];
    setSaid({ words, failed: true });
    announce(words);
    // Nothing the person can change in the form makes these two go through.
    if (reply.status === 'paused' || reply.status === 'ambiguous') {
      focusNext.current = 'make';
      setForm(null);
    }
  };

  const revoke = async (link: ParticipantLink) => {
    const reply = await port.revokeLink({ linkId: link.id });
    if (reply.status === 'revoked' || reply.status === 'ambiguous') await reread();
    focusNext.current = 'said';
    setSaid(reply.status === 'revoked'
      ? { words: S.links.revoked(link.label, reply), failed: false }
      : { words: S.refused[reply.status], failed: true });
  };

  const makeLink = canEdit && !form
    ? <Button ref={makeRef} type="button" variant="text" onClick={start}>{S.links.make}</Button>
    : undefined;
  const newestFirst = [...links].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <section aria-labelledby={titleId}>
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={titleId} className="font-sans text-heading text-ink-900">{S.links.title}</h2>
        {links.length > 0 ? makeLink : null}
      </div>

      {form ? (
        <form
          onSubmit={(event) => void make(event, form.fallback)}
          className="mt-3 max-w-measure space-y-4 border-l-2 border-ink-900 py-1 pl-4 motion-safe:animate-settle"
        >
          <Field label={S.links.name} hint={S.links.nameHint(form.fallback)}>
            <input
              ref={nameRef}
              type="text"
              value={name}
              maxLength={MAX_LINK_LABEL_CHARS}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Choice legend={S.links.expires} value={expiry} options={EXPIRY_OPTIONS} onChange={setExpiry} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" aria-disabled={busy}>{busy ? S.links.submitting : S.links.submit}</Button>
            <Button type="button" onClick={() => { setSaid(null); focusNext.current = 'make'; setForm(null); }}>{S.links.cancel}</Button>
          </div>
        </form>
      ) : null}

      {made ? (
        <div ref={madeRef} tabIndex={-1} role="group" aria-label={S.links.made(made.link.label)} className="mt-3 outline-none focus-visible:outline-2">
          <LinkMade key={made.link.id} name={made.link.label} url={made.url} />
        </div>
      ) : null}

      {said ? (
        <p
          ref={saidRef}
          tabIndex={-1}
          className={cn(
            'mt-3 font-sans text-body outline-none focus-visible:outline-2 motion-safe:animate-settle',
            said.failed ? 'text-error' : 'text-ink-900',
          )}
        >
          {said.words}
        </p>
      ) : null}

      {links.length === 0 ? (
        form ? null : <Empty action={makeLink}>{S.links.none}</Empty>
      ) : (
        <ul aria-label={S.links.title} className={cn('border-t border-ink-300', form || made || said ? 'mt-6' : 'mt-3')}>
          {newestFirst.map((link) => (
            <LinkLine
              key={link.id}
              name={link.label}
              facts={[
                <>{S.links.madeOn} <Time at={link.createdAt} /></>,
                link.revokedAt !== null ? <>{S.links.revokedOn} <Time at={link.revokedAt} /></>
                  : link.expiresAt === null ? S.links.noExpiry
                  : <>{link.expiresAt <= readAt ? S.links.expiredOn : S.links.expiresOn} <Time at={link.expiresAt} /></>,
              ]}
              controls={canEdit && link.revokedAt === null ? (
                <ConfirmInPlace
                  trigger={S.links.revoke}
                  triggerVariant="text"
                  question={S.links.revokeQuestion(link.label)}
                  confirm={S.links.revokeConfirm(link.label)}
                  cancel={S.links.revokeCancel}
                  onConfirm={() => revoke(link)}
                >
                  {S.links.revokeConsequence}
                </ConfirmInPlace>
              ) : undefined}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
