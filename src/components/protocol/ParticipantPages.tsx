'use client';

import type { ReactNode } from 'react';
import { Button, Label, Verbatim } from '@/components/ui';
import { LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import type { ConsentPageView } from '@/lib/protocol/consentPage';
import { V5_CONSENT } from '@/lib/protocol/v5Words';
import { S } from './strings';

/**
 * A missing translation, drawn only in the researcher's frame. A participant
 * never reaches a page with one: a save and "Try it" refuse it.
 */
function Gap({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-sm border border-dashed border-ink-500 px-3 py-2 font-sans text-[13px] leading-[20px] text-ink-500" lang="en">
      {children}
    </p>
  );
}

/**
 * The consent page as a participant reads it, from `renderConsentPage`. With
 * `onAccept` the button is live (a practice interview); without it the page
 * is a preview and nothing on it takes focus.
 */
export function ConsentPage({ page, onAccept, accepting = false }: {
  page: ConsentPageView;
  onAccept?: () => void;
  accepting?: boolean;
}) {
  const { language } = page;
  const acceptClass = 'w-full whitespace-normal';
  return (
    <div lang={LANGUAGE_TAGS[language]} className="space-y-6">
      <div>
        {page.label !== null ? <Label>{page.label}</Label> : <Gap>{S.consent.gapPart('page label', language)}</Gap>}
        <Verbatim as="h1" className="mt-2 text-[26px] font-normal leading-[34px] text-ink-900">{page.name}</Verbatim>
      </div>
      {page.blocks.map((block, index) => block !== null ? (
        <Verbatim key={index} className="whitespace-pre-wrap text-[17px] leading-[28px] text-ink-700">{block}</Verbatim>
      ) : (
        <Gap key={index}>{S.consent.gap(language)} ({index + 1})</Gap>
      ))}
      {page.acceptLabel === null ? (
        <Gap>{S.consent.gapPart('accept button', language)}</Gap>
      ) : onAccept ? (
        <Button type="button" variant="primary" className={acceptClass} onClick={onAccept} disabled={accepting} aria-busy={accepting}>
          {page.acceptLabel}
        </Button>
      ) : (
        <div className="rounded-sm bg-action px-4 py-2 text-center font-sans text-[15px] font-medium text-paper-1">
          {page.acceptLabel}
        </div>
      )}
    </div>
  );
}

/** The ending page's words: the thank-you text and the researcher's contact when set. */
export function ThankYouPage({ text, contact, language }: { text: string | null; contact?: string; language: InterviewLanguage }) {
  return (
    <div lang={LANGUAGE_TAGS[language]} className="space-y-4">
      {text !== null ? (
        <Verbatim className="whitespace-pre-wrap text-[17px] leading-[28px] text-ink-700">{text}</Verbatim>
      ) : (
        <Gap>{S.consent.gapPart('thank-you text', language)}</Gap>
      )}
      {contact ? (
        <p className="font-sans text-[15px] leading-[24px] text-ink-700">
          {V5_CONSENT[language].researcherContact} <span className="text-ink-900">{contact}</span>
        </p>
      ) : null}
    </div>
  );
}

/** The frame a participant page sits in beside the researcher's words. */
export function PreviewFrame({ title, language, children }: { title: string; language: InterviewLanguage; children: ReactNode }) {
  return (
    <figure className="border border-ink-300 bg-paper-1">
      <figcaption className="flex items-baseline justify-between gap-3 border-b border-ink-300 px-4 py-2 font-sans text-[13px] leading-[20px] text-ink-500">
        <span>{title}</span>
        <span>{S.languageName(language)}</span>
      </figcaption>
      <div className="px-5 py-6">{children}</div>
    </figure>
  );
}
