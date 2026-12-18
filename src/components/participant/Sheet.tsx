'use client';

import { useEffect, type ReactNode } from 'react';
import { Measure, Page, ParticipantPage } from '@/components/ui';
import type { Ground } from '@/lib/protocol/ground';
import { INTERVIEW_LANGUAGES, LANGUAGE_TAGS, preferredStudyLanguage, type InterviewLanguage } from '@/lib/i18n/languages';

/**
 * A participant's page: Paper, one column at the reading measure, in the
 * language the participant reads. Once the study is known the page carries
 * the study's colour and quote, and the document takes the study's name.
 */
export function Sheet({
  language,
  title,
  ground,
  quote,
  className,
  children,
}: {
  language: InterviewLanguage;
  title?: string;
  ground?: Ground;
  quote?: 'open' | 'close';
  className?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    document.documentElement.lang = LANGUAGE_TAGS[language];
  }, [language]);
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
  if (ground) {
    return (
      <ParticipantPage ground={ground} name={title} quote={quote} className={className}>
        <main lang={LANGUAGE_TAGS[language]} className="space-y-8">{children}</main>
      </ParticipantPage>
    );
  }
  return (
    <main lang={LANGUAGE_TAGS[language]} className="min-h-dvh bg-paper-0">
      <Page>
        <Measure className="mx-auto space-y-8 py-10 sm:py-14">{children}</Measure>
      </Page>
    </main>
  );
}

/** The browser's language among those `offered`, else the first of them. Before a study is known, every language is offered. */
export function browserLanguage(offered: readonly InterviewLanguage[] = INTERVIEW_LANGUAGES): InterviewLanguage {
  return preferredStudyLanguage({ interviewLanguages: [...offered] }, navigator.languages);
}

/** A date, with the time of day when `withTime`, as the participant's browser writes it in the page's language. */
export function moment(at: number, language: InterviewLanguage, withTime: boolean): string {
  const locale = navigator.languages.find((tag) => tag.toLowerCase().split('-')[0] === language) ?? LANGUAGE_TAGS[language];
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : { year: 'numeric' }),
  }).format(at);
}
