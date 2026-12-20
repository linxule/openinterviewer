import { READING_WORDS } from '@/components/ui';

export const S = {
  loading: 'Loading study analysis…',
  notLoaded: 'This study’s analysis could not be loaded right now.',
  retry: 'Try again',
  noInterviews: 'No kept interviews yet. Markings, codes and comparisons appear here as interviews finish.',
  interviewName: (n: number) => `Interview ${n}`,
  deletedInterview: 'Deleted interview',
  turnShort: (turn: number) => `t.${turn}`,
  turnLabel: (n: number, turn: number) => `${n}.t${turn}`,
  /** Where words are; `offset` is the place in the recording, when the transcript holds one. */
  turnCoord: (n: number, turn: number, offset: string | null) =>
    offset ? `Interview ${n} · turn ${turn} · ${offset}` : `Interview ${n} · turn ${turn}`,
  openTranscript: READING_WORDS.openTranscript,
  unknownPerson: 'Someone on this project',
  noCode: 'No code',
  studyMemos: 'Memos on this study',

  lens: {
    field: 'Readings shown',
    latest: 'Latest reading',
    readBy: 'Read by',
    coverage: (read: number, total: number) => `${read} of ${total} ${total === 1 ? 'interview' : 'interviews'}`,
  },

  groups: {
    legend: 'Compare groups',
    none: 'No groups',
    origin: 'Origin',
    version: 'Version',
    link: 'Participant link',
    conducted: 'Conducted here',
    imported: 'Imported',
    beforeVersion: (version: number) => `Before version ${version}`,
    fromVersion: (version: number) => `From version ${version}`,
    cutField: 'From version',
    size: (label: string, n: number) => `${label}: ${n} ${n === 1 ? 'interview' : 'interviews'}`,
    leftOut: (n: number) =>
      n === 1
        ? '1 interview is in none of these groups and is left out.'
        : `${n} interviews are in none of these groups and are left out.`,
  },

  codes: {
    title: 'Codes',
    summary: (inCodebook: number, proposed: number) => {
      const base =
        inCodebook === 0
          ? 'No codes in the codebook'
          : `${inCodebook} ${inCodebook === 1 ? 'code' : 'codes'} in the codebook`;
      if (proposed === 0) return `${base}.`;
      return `${base} · ${proposed} proposed by ${proposed === 1 ? 'a reading' : 'readings'}.`;
    },
    empty: 'No codes in the codebook yet.',
    addedBy: (name: string) => `added by ${name}`,
    interviewsCount: (withCode: number, total: number) =>
      `${withCode} of ${total} ${total === 1 ? 'interview' : 'interviews'}`,
    editProtocol: 'Edit analysis protocol',
    openForm: 'Add a code',
    labelField: 'Code name',
    definitionField: 'Definition',
    save: 'Add code',
    saving: 'Adding…',
    cancel: 'Cancel',
    added: (label: string) => `Added “${label}” to the codebook.`,
    exists: (label: string) => `“${label}” is already in the codebook.`,
    proposedHeading: 'Proposed by a reading',
    addToCodebook: 'Add to codebook',
  },

  matrix: {
    title: 'Codes across interviews',
    intro: 'Counted from each interview’s latest reading and researchers’ marks.',
    lensIntro: 'Passages per code and interview, counted from readings by',
    lensIntroTail: ', suggestions a person kept from any reading, and researchers’ marks.',
    /** Under an interview's number, while a model's lens is on: the intro names the model. */
    noReading: 'No reading',
    codeColumn: 'Code',
    interviewsColumn: 'Interviews',
    cellLabel: (code: string, interviewNumber: number, count: number) =>
      `${code}, Interview ${interviewNumber}: ${count} ${count === 1 ? 'passage' : 'passages'}`,
  },

  passages: {
    title: 'Passages across interviews',
    intro: (passagesCount: number, interviewsWithPassages: number, totalInterviews: number) =>
      `${passagesCount} ${passagesCount === 1 ? 'passage' : 'passages'} across ${interviewsWithPassages} of ${totalInterviews} ${totalInterviews === 1 ? 'interview' : 'interviews'}.`,
    empty: 'No passages marked or suggested yet. Open an interview to mark a passage or request a reading.',
    filteredEmpty: 'No passages match this filter.',
    filterCode: 'Code',
    allCodes: 'All codes',
    filterInterview: 'Interview',
    allInterviews: 'All interviews',
    clearFilter: 'Show all passages',
    showAllCount: (count: number) => `Show all ${count} passages`,
    proposedSuffix: (label: string) => `${label} (proposed)`,
  },

  mode: {
    legend: 'Across interviews',
    compare: 'Compare marked passages',
    ask: 'Ask about whole transcripts',
  },

  comparisons: {
    title: 'Comparisons',
    none: 'No comparison yet.',
    noPassagesYet: 'Mark a passage or complete an interview reading before running a comparison.',
    run: 'Run comparison',
    running: 'Starting…',
    runAgain: 'Get a new comparison',
    queued: 'A comparison is running. Check back shortly for the result.',
    checkStatus: 'Check status',
    failed: 'The last comparison failed before it could be saved.',
    recoveryRequired: 'The last comparison did not confirm whether it finished. Run a new comparison when ready.',
    choose: 'Saved comparison',
    option: (index: number, total: number, date: string | null) =>
      date ? `${READING_WORDS.comparison} ${index} of ${total} · ${date}` : `${READING_WORDS.comparison} ${index} of ${total}`,
    by: 'Comparison by',
    noModelNamed: 'model not named',
    requestedAs: 'Requested as',
    readingsBy: 'Readings by',
    modelField: 'Comparison model',
    thinkingField: 'Thinking',
    unlistedModel: 'a model not in this list',
    lensScope: 'A new comparison reads passages from readings by',
    lensScopeTail: (selected: number, total: number) =>
      selected === total
        ? ', suggestions a person kept and people’s marks.'
        : `, suggestions a person kept and people’s marks: ${selected} of ${total} interviews have any.`,
    unreadByModel: (numbers: readonly number[]) =>
      numbers.length === 0
        ? 'Some of these interviews have no reading by this model yet, so no comparison was started.'
        : `${numbers.map((n) => `Interview ${n}`).join(', ')} ${numbers.length === 1 ? 'has' : 'have'} no reading by this model yet, so no comparison was started.`,
    groupCountsLine: (label: string, supported: number, total: number, challenged: number, noPassageCited: number) =>
      `${label}: supporting passages from ${supported} of ${total} ${total === 1 ? 'interview' : 'interviews'} · challenging passages from ${challenged} · no passage cited from ${noPassageCited}`,
    groupsRead: 'Groups compared',
    codebookVersion: (v: number) => `Codebook from version ${v}`,
    interviewsRead: (n: number) => `${n} ${n === 1 ? 'interview' : 'interviews'} read`,
    deletedNote: (n: number) =>
      n === 1
        ? '1 interview was deleted after this comparison.'
        : `${n} interviews were deleted after this comparison.`,
    countsLine: (supported: number, total: number, challenged: number, noPassageCited: number) =>
      `Supporting passages from ${supported} of ${total} ${total === 1 ? 'interview' : 'interviews'} · challenging passages from ${challenged} · no passage cited from ${noPassageCited}`,
    supportingLabel: 'Supporting',
    challengingLabel: 'Challenging',
    divergencesHeading: 'Divergences',
    limitationsHeading: 'What these passages cannot tell us',
    snapshotTitle: 'Passages this comparison read',
    snapshotSummary: (passagesCount: number, interviewsCount: number) =>
      `${passagesCount} ${passagesCount === 1 ? 'passage' : 'passages'} from ${interviewsCount} ${interviewsCount === 1 ? 'interview' : 'interviews'}, as they stood when this comparison ran.`,
    snapshotNoPassages: 'Read with no marked passages.',
    patternSuggested: 'Suggested',
    patternKeptPrefix: 'Kept by ',
    patternEditedPrefix: 'Edited by ',
    patternRemovedBy: (name: string) => `Removed by ${name}`,
    findingKept: 'Finding kept.',
    findingUpdated: 'Finding updated.',
    findingRemoved: 'Finding removed.',
    findingRestored: 'Finding restored.',
    keepPattern: 'Keep',
    editPattern: 'Edit',
    removePattern: 'Remove',
    restorePattern: 'Restore',
    ideaField: 'Central idea',
    saveEdit: 'Save finding',
    savingEdit: 'Saving…',
    cancelEdit: 'Cancel',
    conflictBy: (name: string) => `${name} updated this finding first; showing their change.`,
    startFollowup: 'Start a follow-up study',
    draftingFollowup: 'Drafting follow-up…',
    followupHeading: 'Follow-up study draft',
    followupName: 'Study name',
    followupQuestion: 'Research question',
    followupGuide: 'Proposed guide questions',
    createFollowup: 'Create follow-up study',
    creatingFollowup: 'Creating…',
    cancelFollowup: 'Dismiss',
    followupCreated: (name: string) => `Created follow-up study “${name}”.`,
    openFollowup: 'Open follow-up study',
    followupLimited: 'Shared AI budget reached. Try again shortly.',
    followupFailed: 'Could not draft the follow-up study right now.',
    followupInProgress: 'A follow-up draft for this finding is still running. Try again shortly.',
    followupUncertain: 'The follow-up draft was interrupted before its outcome was confirmed. Start a follow-up study again when ready.',
    requested: 'Comparison queued.',
    requestedNotRefreshed: 'Comparison queued, but this page could not refresh right now.',
    busy: 'Another comparison is already running for this study. Wait for it to finish before starting a new one.',
    limited: (seconds: number) => `Shared AI budget reached. Try again in ${seconds} seconds.`,
    unconfirmed: 'Could not confirm whether that change was saved.',
  },

  ask: {
    title: 'Ask about whole transcripts',
    intro: 'Reads the full text of the selected interviews directly, rather than marked passages.',
    questionField: 'Question',
    submit: 'Ask transcripts',
    submitting: 'Asking…',
    empty: 'No saved transcript questions yet.',
    notLoaded: 'Saved transcript questions could not be loaded right now.',
    interviewsScope: (selected: number, total: number) =>
      selected === total
        ? `${selected} ${selected === 1 ? 'interview' : 'interviews'}`
        : `${selected} of ${total} interviews`,
    chooseInterviews: 'Choose interviews',
    hideInterviews: 'Hide interview selection',
    groupsAsked: 'Asked across groups',
    interviewsLegend: 'Interviews included',
    selectAllInterviews: 'Select all',
    selectLatest: (max: number) => `Select latest ${max}`,
    clearInterviews: 'Clear',
    maxInterviewsNote: (max: number) => `Up to ${max} interviews can be read in one question.`,
    supporting: 'Supporting',
    challenging: 'Challenging',
    uncertain: 'Uncertain',
    limitations: 'Limitations',
    failed: 'This question failed before an answer was returned.',
    recoveryRequired: 'This question was interrupted before its outcome was confirmed.',
    running: 'Running…',
    asked: 'Answer saved.',
    unsaved: 'Answer ready, not yet saved. Save it before leaving this page.',
    unsavedBadge: 'Not yet saved',
    saveAnswer: 'Save answer',
    savingAnswer: 'Saving…',
    emptyCorpus: 'Keep at least one interview before asking about transcripts.',
    tooLarge: 'The transcripts exceed one question’s size limit.',
    unreadable: (numbers: readonly number[]) =>
      `${numbers.map((n) => `Interview ${n}`).join(', ')} can’t be read, so nothing was asked. Leave ${numbers.length === 1 ? 'it' : 'them'} out and ask again.`,
    quotaLimited: 'Shared AI budget or saved-question limit reached.',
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
