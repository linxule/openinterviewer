// Every word the Interviews place shows a researcher: the list, its search and
// the interview page. English only in 6.0. A participant's and an
// interviewer's words are never here: they are the transcript's own.

import { LANGUAGE_ENGLISH_NAMES, type InterviewLanguage } from '@/lib/i18n/languages';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const S = {
  interview: (number: number) => `Interview ${number}`,
  /** A 5.x interview's record does not say how it ended. */
  endingUnknown: 'Ending unknown',
  languageName: (language: InterviewLanguage) => LANGUAGE_ENGLISH_NAMES[language].replace(/ \(.*\)$/, ''),

  load: {
    forbidden: 'Your role in this project does not let you see its interviews.',
    'not-found': 'There is no study at this address. It may have been deleted.',
    held: 'The installation is not showing interviews at the moment. Try again in a few minutes.',
    unavailable: 'The interviews could not be loaded.',
    invalid: 'This address does not name a study’s interviews.',
  },
  tryAgain: 'Try again',

  list: {
    label: 'Interviews',
    search: 'Search interviews',
    searchHint: 'A number, a participant’s reference, or words that were said.',
    count: (count: number) => plural(count, 'interview', 'interviews'),
    empty: 'No interviews yet.',
    matches: (count: number, query: string) => (
      count === 0 ? `No interview matches “${query}”.` : `${plural(count, 'interview matches', 'interviews match')} “${query}”.`
    ),
    matchesLabel: 'Matching interviews',
    byNumber: 'by number',
    byReference: (reference: string) => `reference ${reference}`,
    said: (turn: number) => `t. ${turn}`,
    /** Where an excerpt leaves off inside a turn. */
    cut: '…',
    more: (count: number) => `and ${plural(count, 'more time', 'more times')}`,
    searching: 'Searching what was said…',
    wordsFailed: 'What was said could not be searched. Matches by number and reference are shown.',
    wordsTooLong: (most: number) => `Words to search for can be at most ${most} characters. Matches by number and reference are shown.`,
    clear: 'Show all interviews',
  },

  page: {
    all: 'All interviews',
    previous: 'Previous',
    next: 'Next',
    previousLabel: (number: number) => `Previous: Interview ${number}`,
    nextLabel: (number: number) => `Next: Interview ${number}`,
    notFound: (number: number) => `There is no interview ${number} in this study. It may have been deleted.`,
    unreadable: 'This interview’s record could not be read.',
    minutes: (count: number) => plural(count, 'minute', 'minutes'),
    version: (number: number) => `version ${number}`,
    interviewer: 'Interviewer',
    noModelNamed: 'the provider named no model',
    noted: 'Noted by the interviewer',
    declined: 'declined to say',
    marksFailed: 'The passages and readings of this interview could not be loaded.',
    memos: 'Memos on this interview',
    memosFailed: 'The memos of this interview could not be loaded.',
    delete: {
      trigger: (number: number) => `Delete interview ${number}`,
      question: (number: number) => `Delete interview ${number}?`,
      consequence: 'Its transcript, passages, readings and memos are deleted for everyone in the project. This cannot be undone.',
      cancel: 'Keep it',
      deleted: (number: number) => `Interview ${number} was deleted.`,
      unconfirmed: (number: number) => `We couldn’t confirm whether interview ${number} was deleted.`,
      notDeleted: (number: number) => `Interview ${number} was not deleted.`,
    },
    reply: {
      forbidden: 'Your role in this project does not let you change it. Nothing was changed.',
      'not-found': 'This is no longer here. It may have been deleted.',
      held: 'The installation is not taking changes at the moment. Nothing was changed. Try again in a few minutes.',
      unavailable: 'That didn’t go through. Nothing was changed.',
      invalid: 'That could not be done as asked. Nothing was changed.',
    },
    check: 'Check',
  },

  v5: {
    kept: 'Kept from 5.x',
    saved: 'saved',
    ending: 'How it ended: unknown',
    model: 'Interviewer model: unknown',
    askedFor: 'the study asked for',
    consentPage: 'Consent page shown: unknown',
    accepted: 'accepted',
    consentTime: 'time of consent: unknown',
    synthesis: '5.x synthesis',
    keyPoints: 'Key points',
    themes: 'Themes',
    stated: 'Stated',
    revealed: 'Revealed',
    contradictions: 'Contradictions',
  },
};
