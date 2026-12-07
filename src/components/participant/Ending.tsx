'use client';

import { useLayoutEffect, useRef } from 'react';
import { Coordinate, Label, Turn, Verbatim } from '@/components/ui';
import { COMPLETE_ENDINGS, type SessionEnd } from '@/lib/conversation/types';
import { messagesFor } from '@/lib/i18n/messages';
import type { SessionPage } from '@/lib/storage/methods';
import { Sheet } from './Sheet';

/**
 * How the interview ended, as the participant is told it. A kept interview
 * closes its quote: the words the participant gave are complete and kept. It
 * shows the researcher's thank-you text and the reference to quote to the
 * researcher; one that was not kept shows neither.
 */
export function Ending({ page, how, reference, closing }: {
  page: SessionPage;
  how: SessionEnd;
  reference: string | null;
  /** The interviewer's last words, for the participant who has just been sent them. */
  closing?: string;
}) {
  const messages = messagesFor(page.language);
  const m = messages.ending;
  const complete = (COMPLETE_ENDINGS as readonly SessionEnd[]).includes(how);
  const kept = reference !== null;
  const reason = how === 'lapsed' ? m.lapsed : m.endedByResearcher;
  // The ending takes the place of the interview: a screen reader is told so.
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);

  return (
    <Sheet language={page.language} title={page.name} ground={page.ground} quote={kept ? 'close' : 'open'}>
      <h1 ref={heading} tabIndex={-1} className="font-sans text-title text-ink-900">
        {how === 'withdrawn' ? m.deletedTitle : complete ? m.thankYou : m.endedTitle}
      </h1>

      {closing ? (
        <Turn speaker="interviewer">
          <span className="sr-only">{messages.interview.srInterviewer} </span>
          <span className="whitespace-pre-wrap">{closing}</span>
        </Turn>
      ) : null}

      {complete ? null : (
        <p className="font-sans text-body text-ink-700">
          {how === 'withdrawn' ? m.deleted : `${reason} ${kept ? m.keptSoFar : m.notKept}`}
        </p>
      )}

      {kept && page.thankYou !== null ? (
        <Verbatim size="prose" className="whitespace-pre-wrap text-ink-900">{page.thankYou}</Verbatim>
      ) : null}

      {complete && kept ? <p className="font-sans text-body text-ink-700">{m.saved}</p> : null}

      {kept ? (
        <div>
          <p className="flex flex-wrap items-baseline gap-x-3">
            <Label>{m.reference}</Label>
            <Coordinate className="select-all text-body text-ink-900">{reference}</Coordinate>
          </p>
          <p className="mt-2 font-sans text-meta text-ink-500">{m.referenceNote}</p>
        </div>
      ) : null}

      {page.researcherContact ? (
        <p className="font-sans text-body text-ink-700">
          {m.contact} <span className="text-ink-900">{page.researcherContact}</span>
        </p>
      ) : null}
    </Sheet>
  );
}
