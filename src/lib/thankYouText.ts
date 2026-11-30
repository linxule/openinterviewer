import type { InterviewLanguage } from './i18n/languages';
import { messagesFor } from './i18n/messages';

/**
 * What a participant reads when the researcher wrote nothing: complete prose,
 * interpolated from the study, containing no placeholder — `defaultConsentText`'s
 * rule, for `defaultConsentText`'s reason.
 */
export function defaultThankYouText(studyName: string, language: InterviewLanguage = 'en'): string {
  return messagesFor(language).defaults.thankYouText(studyName);
}

/** A starting point the researcher inserts and then edits; participants read whatever is saved. */
export const THANK_YOU_TEMPLATE = [
  'Thank you for taking part in [study name].',
  '[Say what happens next: when the study closes, whether you will share findings, how long the data is kept.]',
].join('\n\n');
