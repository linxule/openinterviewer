// All English screen copy for the Files place, gathered in one module.

import { LANGUAGE_ENGLISH_NAMES, LANGUAGE_NATIVE_NAMES, type InterviewLanguage } from '@/lib/i18n/languages';
import type { MethodReply } from '@/lib/storage/methods';

type RefusalStatus = Exclude<
  (MethodReply<'listRevisions'> | MethodReply<'readRevision'> | MethodReply<'deleteStudy'>)['status'],
  'revisions' | 'found' | 'deleted'
>;

export function languageDisplayName(language: InterviewLanguage): string {
  const english = LANGUAGE_ENGLISH_NAMES[language];
  const native = LANGUAGE_NATIVE_NAMES[language];
  return native === english ? english : `${native} (${english})`;
}

export const S = {
  load: {
    retry: 'Try again',
    stale: 'Showing the versions loaded earlier.',
    held: 'This installation is paused for maintenance. Try again in a moment.',
    unavailable: 'Could not load the versions of this study.',
    forbidden: 'You do not have access to these files.',
    'not-found': 'This study could not be found.',
    invalid: 'This request could not be read.',
  },
  studyFiles: {
    title: 'Study files',
    intro: 'Everything collected and made in this study leaves in open formats that need no OpenInterviewer code to read.',
    archiveTitle: 'Everything in one archive',
    archiveDetail:
      'Transcripts, readings, passages, codes, memos, every version’s consent page and interviewer instructions, a data dictionary, and an integrity manifest. ZIP.',
    archiveAction: 'Download study archive',
    formatsLabel: 'Individual open formats',
    transcriptsTitle: 'Transcripts',
    transcriptsDetail: 'One Markdown file with every kept interview in permanent number order.',
    transcriptsAction: 'Download transcripts (.md)',
    tablesTitle: 'Interviews and turns',
    tablesDetail: 'CSV tables for spreadsheets, R, or Python.',
    interviewsCsvAction: 'Interviews (.csv)',
    turnsCsvAction: 'Turns (.csv)',
    analysisTablesTitle: 'Readings, passages, codes, and memos',
    analysisTablesDetail: 'Model readings, marked and suggested passages with offsets, codebook counts, and memos with author names.',
    readingsCsvAction: 'Readings (.csv)',
    passagesCsvAction: 'Passages (.csv)',
    codesCsvAction: 'Codes (.csv)',
    memosCsvAction: 'Memos (.csv)',
    recordsTitle: 'Structured records',
    recordsDetail: 'Exact turn text, versions, comparisons, and decisions.',
    jsonlAction: 'Interviews (.jsonl)',
    jsonAction: 'Full study (.json)',
  },
  projectFiles: {
    title: 'Project files',
    intro: (projectName: string) => `Every study in ${projectName}, packaged together.`,
    downloadZip: 'Download project',
    downloadTranscripts: 'Project transcripts (.md)',
    openProject: (projectName: string) => `Open ${projectName}`,
  },
  consent: {
    title: 'Consent pages',
    intro: 'The consent page offered by each saved version, in each of its languages.',
    empty: 'No saved versions yet.',
    interviewsCount: (n: number) => `${n} ${n === 1 ? 'interview' : 'interviews'}`,
    inProgressCount: (n: number) => `${n} in progress`,
    loadLanguages: 'Load languages',
    view: (language: InterviewLanguage) => `View ${LANGUAGE_NATIVE_NAMES[language]}`,
    viewing: (language: InterviewLanguage) => `Viewing ${LANGUAGE_NATIVE_NAMES[language]}`,
    download: (language: InterviewLanguage) => `Download ${LANGUAGE_NATIVE_NAMES[language]} (.md)`,
    previewFrameLabel: (version: number) => `What a participant reads · version ${version}`,
    hidePreview: 'Hide page',
    gapLabel: (language: InterviewLanguage) => `No ${LANGUAGE_ENGLISH_NAMES[language]} page label in this version`,
    gapBlock: (language: InterviewLanguage, index: number) =>
      `No ${LANGUAGE_ENGLISH_NAMES[language]} text for block ${index}`,
    gapAccept: (language: InterviewLanguage) => `No ${LANGUAGE_ENGLISH_NAMES[language]} accept button in this version`,
  },
  download: {
    preparing: (label: string) => `Preparing ${label}…`,
    saved: (filename: string) => `Downloaded ${filename}.`,
    changed: 'The study changed while the file was being prepared. Try downloading again.',
    unauthorized: 'Your sign-in has ended. Reload the page to sign in again.',
    forbidden: 'You do not have access to download this file.',
    notFound: 'This study or version could not be found.',
    unavailable: 'Could not prepare the download right now. Try again in a moment.',
  },
  deleteStudy: {
    title: 'Delete this study',
    intro: (interviews: number) =>
      interviews > 0
        ? `Permanently deletes this study and its ${interviews} ${interviews === 1 ? 'interview' : 'interviews'}, readings, passages, memos, and participant links from this installation. Downloaded files are not affected.`
        : 'Permanently deletes this study, its versions, memos, and participant links from this installation. Downloaded files are not affected.',
    trigger: 'Delete study',
    question: (studyName: string, interviews: number) =>
      interviews > 0
        ? `Delete ${studyName} and its ${interviews} ${interviews === 1 ? 'interview' : 'interviews'}?`
        : `Delete ${studyName}?`,
    consequence:
      'Every version, interview, reading, passage, memo, and participant link in this study will be removed from this installation. Downloaded files are not affected. This cannot be undone.',
    confirm: 'Delete study',
    cancel: 'Keep study',
    deletedHeading: 'Study deleted',
    deletedMessage: (studyName: string) => `${studyName} was deleted from this installation.`,
    backToProject: (projectName: string) => `Back to ${projectName}`,
  },
  refused: {
    forbidden: 'Only the project owner can delete a study.',
    'not-found': 'This study was already removed or cannot be found.',
    held: 'This installation is paused for maintenance. Try again once it reopens.',
    unavailable: 'Could not reach study storage. Nothing was confirmed.',
    ambiguous: 'The connection dropped before storage answered. Reload to check whether the study was deleted.',
    invalid: 'This request could not be read.',
  } satisfies Record<RefusalStatus, string>,
} as const;
