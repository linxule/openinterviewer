import type { InterviewLanguage } from './i18n/languages'
import { messagesFor } from './i18n/messages'

/**
 * The default consent text a study saves when the researcher leaves the field
 * blank. Generated from the research question at save time so participants
 * never read an unfilled placeholder. The researcher may overwrite it.
 */
export function defaultConsentText(researchQuestion: string, language: InterviewLanguage = 'en'): string {
  return messagesFor(language).defaults.consentText(researchQuestion)
}
