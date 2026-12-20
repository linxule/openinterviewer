import { READING_WORDS } from '@/components/ui';
import { languageName, type InterviewLanguage } from '@/lib/i18n/languages';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export type AnalysisJob = 'reading' | 'crossCase' | 'explore';

export const S = {
  actions: {
    downloadProtocol: 'Download protocol (.md)',
    save: 'Save',
    saving: 'Saving…',
    continue: 'Continue',
    change: 'Change',
    moveUp: 'Move up',
    moveDown: 'Move down',
    remove: 'Remove',
    undo: 'Undo',
    showMe: 'Show me',
    discard: 'Discard them',
    discardChanges: 'Discard changes',
    check: 'Check',
    tryAgain: 'Try again',
    cancel: 'Cancel',
  },

  context: {
    researchQuestion: 'Research question',
    noResearchQuestion: 'No research question yet.',
    editOnOverview: 'Edit on Overview',
    addOnOverview: 'Add on Overview',
  },

  status: {
    unsaved: 'Unsaved changes',
    keptInTab: 'Unsaved changes · kept in this tab until you save',
    notKept: 'Unsaved changes · this browser could not keep a copy, so they are lost if you close the tab',
  },

  focus: {
    title: 'Reading focus and language',
    intro: 'What a model attends to when reading one interview, and the language it writes its notes in.',
    focusField: 'Reading focus',
    languageField: 'Reading language',
    noFocus: 'No reading focus set.',
    notesIn: (language: string) => `Notes in ${language}`,
    quoted: (words: string) => `“${words}”`,
  },

  codebook: {
    title: 'Codebook',
    intro: 'The codes a person or a reading may give a passage. Changing the codebook never alters what participants see.',
    empty: 'No codes in the codebook yet.',
    unnamed: 'Unnamed code',
    code: (index: number) => `code ${index + 1}`,
    labelField: 'Code name',
    definitionField: 'Definition (optional)',
    add: '+ Add code',
    pasteOpen: 'Paste starter codes',
    pasteField: 'Starter codes',
    pasteHint: 'One code per line: Code name — optional definition, or Code name: optional definition.',
    pasteAdd: 'Add codes',
    pasted: (count: number) => `Added ${plural(count, 'code', 'codes')} to the codebook.`,
    pastedAllExisting: 'Those codes are already in the codebook.',
    proposedHeading: 'Proposed by a reading',
    addToCodebook: 'Add to codebook',
    promoted: (label: string) => `Added “${label}” to the codebook.`,
    interviewsCount: (withCode: number, total: number) =>
      `${withCode} of ${total} ${total === 1 ? 'interview' : 'interviews'}`,
    summaryEmpty: 'No codes yet.',
    summaryCount: (count: number) => plural(count, 'code', 'codes'),
    summaryLabels: (shown: readonly string[], extra: number) =>
      extra > 0 ? `${shown.join(', ')} (+${extra} more)` : shown.join(', '),
  },

  list: {
    moved: (index: number, count: number) => `Moved to position ${index + 1} of ${count}.`,
    removed: (what: string) => `Removed ${what}.`,
    removedAnnounce: (what: string) => `Removed ${what}. Undo brings it back.`,
    moveControl: (direction: 'up' | 'down', what: string) =>
      `${direction === 'up' ? 'Move up' : 'Move down'}, ${what}`,
    removeControl: (what: string) => `Remove, ${what}`,
    restored: 'Brought back.',
  },

  models: {
    title: 'Analysis models',
    intro: 'Which model reads individual transcripts, compares marked passages, and answers questions across transcripts.',
    sameCheckbox: 'Use the same model and thinking level for all analysis tasks',
    allTasksLabel: 'Model for all analysis tasks',
    allSame: (label: string) => `All analysis tasks use ${label}`,
    one: {
      reading: (label: string) => `Reading each interview uses ${label}.`,
      crossCase: (label: string) => `Comparing interviews uses ${label}.`,
      explore: (label: string) => `Answering questions about transcripts uses ${label}.`,
    } satisfies Record<AnalysisJob, (label: string) => string>,
    taskHeading: {
      reading: 'Interview readings',
      crossCase: 'Cross-case comparison',
      explore: 'Transcript Q&A',
    } satisfies Record<AnalysisJob, string>,
    summaryTaskPrefix: {
      reading: 'Reading',
      crossCase: 'Comparisons',
      explore: 'Questions',
    } satisfies Record<AnalysisJob, string>,
    thinkingFact: (label: string) => `Thinking: ${label}`,
    editModelShortcut: (scope: string, model: string) => `Change ${scope} model (${model})`,
    editThinkingShortcut: (scope: string, effort: string) => `Change ${scope} thinking level (${effort})`,
    unlisted: 'a model not in this list',
  },

  testReading: {
    title: 'Test on one interview',
    intro: 'Run a reading on one kept interview to check how your focus and codebook perform.',
    interviewField: 'Interview',
    interviewLabel: (number: number) => `Interview ${number}`,
    run: 'Run test reading',
    saveAndRun: 'Save and run test reading',
    running: 'Running…',
    waiting: 'Reading running…',
    checkStatus: 'Check status',
    noneYet: 'No reading yet for this interview.',
    noSummary: 'No summary returned.',
    noPassages: 'No passages suggested in this reading.',
    suggestedHeading: (count: number) =>
      count === 1 ? '1 suggested passage' : `${count} suggested passages`,
    noCode: 'No code',
    versionFact: (version: number) => `Version ${version}`,
    noModelNamed: 'a model the provider did not name',
    served: 'served as',
    openTranscript: READING_WORDS.openTranscript,
    savedAndQueued: (number: number) => `Saved protocol and queued a test reading for Interview ${number}.`,
    queued: (number: number) => `Queued a test reading for Interview ${number}.`,
    savedAndReady: (number: number) => `Saved protocol and completed a test reading for Interview ${number}.`,
    ready: (number: number) => `Test reading ready for Interview ${number}.`,
    stillRunning: 'Reading is still running.',
    notStarted: 'No new test reading started. Run a test reading when ready.',
    olderRunning: (runningVersion: number) =>
      `A reading from version ${runningVersion} is still running; wait for it to finish, then run a test reading.`,
    savedButOlderRunning: (savedVersion: number, runningVersion: number) =>
      `Saved as version ${savedVersion}. A reading from version ${runningVersion} is still running; wait for it to finish, then run a test reading.`,
    failedRun: 'The last reading failed before it could be saved.',
    recoveryRequired: 'The last reading did not confirm whether it finished. Run a new test reading when ready.',
    stateChanged: 'Another reading started or finished for this interview. Showing the latest state.',
    savedAndStateChanged: (savedVersion: number) =>
      `Saved as version ${savedVersion}. Another reading started or finished for this interview. Showing the latest state.`,
    limited: (seconds: number) => `Shared AI budget reached. Try again in ${seconds} seconds.`,
    unconfirmed: 'Could not confirm whether that test reading started.',
  },

  save: {
    saved: (number: number) => `Saved as version ${number}.`,
    usingSaved: (number: number) => `Showing version ${number} as it was saved. Your draft was discarded.`,
    startedFrom: (number: number) => `Your draft started from version ${number}`,
    tooLarge: 'The protocol is too large to save.',
    refused: (count: number) => `${plural(count, 'part', 'parts')} of this analysis protocol can’t be saved as written.`,
    missingLanguages: (count: number, languages: readonly InterviewLanguage[]) =>
      `Add ${languages.map(languageName).join(' and ')} text for ${plural(count, 'part', 'parts')}.`,
    forbidden: 'Your role in this project no longer lets you save. Your changes are still on this page.',
    notFound: 'There is no study at this address. It may have been deleted.',
    held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
    unavailable: 'That didn’t go through. Nothing was saved.',
    invalid: 'The installation did not accept this analysis protocol as written. Nothing was saved.',
    ambiguous: 'We couldn’t confirm whether that was saved.',
    notSavedAfterCheck: 'It was not saved. Your changes are still here.',
    restored: (when: string) => `Restored your unsaved changes from ${when}.`,
    discarded: 'Discarded your unsaved changes.',
  },

  stale: {
    lead: (by: string | null, number: number) =>
      `${by ?? 'Someone'} saved version ${number} while you were editing; your draft is still here.`,
    leadSelf: (number: number) =>
      `You saved version ${number} in another tab while you were editing here; this draft is still here.`,
    savedVersion: (number: number) => `Saved version (${number})`,
    myDraft: 'Your draft',
    nothing: 'not there',
    at: (side: string, noun: string | undefined, position: number | null) =>
      position !== null && noun ? `${side}, ${noun} ${position}` : side,
    absent: (label: string, nothing: string) => `${label}: ${nothing}`,
    nounCode: 'code',
    useSaved: 'Use saved version',
    keepMine: 'Keep my draft and save',
    same: 'Your draft and the saved version say the same thing.',
    lists: 'Where they differ',
  },

  reply: {
    held: 'This workspace is temporarily paused for maintenance.',
    unavailable: 'Could not reach the study store. Try again.',
    forbidden: 'You do not have permission for that action.',
    'not-found': 'That record is no longer available.',
    invalid: 'That request was not accepted.',
    ambiguous: 'Could not confirm whether that change was saved.',
  },
} as const;
