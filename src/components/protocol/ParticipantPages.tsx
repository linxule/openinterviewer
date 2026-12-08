'use client';

import type { ReactNode } from 'react';
import { Button, Gap, Label, PaperFrame, PRIMARY_LOOK, Verbatim } from '@/components/ui';
import { cn } from '@/lib/cn';
import { LANGUAGE_TAGS, languageName, type InterviewLanguage } from '@/lib/i18n/languages';
import type { ConsentPageView } from '@/lib/protocol/consentPage';
import { V5_CONSENT } from '@/lib/protocol/v5Words';
import { S } from './strings';

/**
 * The consent page as a participant reads it, from `renderConsentPage`. With
 * `onAccept` the button is live (a practice interview); without it the page
 * is a preview and nothing on it takes focus. A missing translation is a
 * `Gap`, drawn only in a researcher's frame: a save and "Try it" refuse it.
 */
export function ConsentPage({ page, heading, onAccept, accepting = false }: {
  page: ConsentPageView;
  /** `h1` when this is the whole page (the participant's own); `h2` inside a researcher's screen, whose place holds the h1. */
  heading: 'h1' | 'h2';
  onAccept?: () => void;
  accepting?: boolean;
}) {
  const { language } = page;
  return (
    <div lang={LANGUAGE_TAGS[language]} className="space-y-6">
      <div className="space-y-2">
        {page.label !== null ? <Label>{page.label}</Label> : <Gap lang="en">{S.consent.gapPart('page label', language)}</Gap>}
        {/* The page's own heading is where focus goes when the page opens. */}
        <Verbatim as={heading} size="display" tabIndex={heading === 'h1' ? -1 : undefined} className={cn('text-ink-900', heading === 'h1' && '@5xl:sr-only')}>{page.name}</Verbatim>
      </div>
      {page.blocks.map((block, index) => block !== null ? (
        <Verbatim key={index} size="prose" className="whitespace-pre-wrap text-ink-700">{block}</Verbatim>
      ) : (
        <Gap key={index} lang="en">{S.consent.gap(language)} ({index + 1})</Gap>
      ))}
      {page.acceptLabel === null ? (
        <Gap lang="en">{S.consent.gapPart('accept button', language)}</Gap>
      ) : onAccept ? (
        <Button variant="primary" className="w-full whitespace-normal" onClick={onAccept} disabled={accepting} aria-busy={accepting}>
          {page.acceptLabel}
        </Button>
      ) : (
        <p className={cn(PRIMARY_LOOK, 'flex w-full whitespace-normal text-center')}>
          {page.acceptLabel}
        </p>
      )}
    </div>
  );
}

/** The ending page's words: the thank-you text and the researcher's contact when set. */
export function ThankYouPage({ text, contact, language }: { text: string | null; contact?: string; language: InterviewLanguage }) {
  return (
    <div lang={LANGUAGE_TAGS[language]} className="space-y-4">
      {text !== null ? (
        <Verbatim size="prose" className="whitespace-pre-wrap text-ink-700">{text}</Verbatim>
      ) : (
        <Gap lang="en">{S.consent.gapPart('thank-you text', language)}</Gap>
      )}
      {contact ? (
        <p className="font-sans text-body text-ink-700">
          {V5_CONSENT[language].researcherContact} <span className="text-ink-900">{contact}</span>
        </p>
      ) : null}
    </div>
  );
}

/** The participant's page beside the researcher's words: always Paper, named for a screen reader. */
export function Preview({ title, language, children }: { title: string; language: InterviewLanguage; children: ReactNode }) {
  return <PaperFrame label={title} aside={languageName(language)}>{children}</PaperFrame>;
}
