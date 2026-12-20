// Every word the researcher's shell shows: the top bar, the frame of a study's
// places, and what a person reads when a study cannot be shown. English only.

export const S = {
  product: 'OpenInterviewer',
  skip: 'Skip to content',
  /** Names the top bar's links for a screen reader. */
  places: 'Places',
  studies: 'Studies',
  installation: 'Installation',
  signOut: 'Sign out',
  signIn: 'Sign in',
  useAnotherAccount: 'Use another account',
  tryAgain: 'Try again',
  loading: 'Loading…',

  interview: (number: number) => `Interview ${number}`,
  /** The heading of the memos on a study, on its Overview. */
  studyMemos: 'Memos on this study',
  /** A place whose screen has not been built: the frame stands, the place says so. */
  unbuilt: 'This place is not built yet.',
  newStudy: 'New study',
  untitledStudy: 'Untitled study',

  newStudyForm: {
    name: 'Study name',
    nameRequired: 'Enter a name for this study.',
    color: 'Color',
    researchQuestion: 'Research question',
    researchQuestionHint: 'Optional. Guides the interviewer and readings; you can refine it at any time.',
    startWith: 'Start with',
    startOptions: {
      'interview-protocol': 'Design interview protocol',
      import: 'Import transcripts',
      'analysis-protocol': 'Design analysis protocol',
    },
    submit: 'Create study',
    creating: 'Creating study…',
    cancel: 'Cancel',
    tryAgain: 'Try again',
    openExisting: 'Open study',
    alreadyCreated: 'This study was already created in this tab.',
    errors: {
      forbidden: 'Your role in this project no longer lets you create a study.',
      'not-found': 'This project could not be found.',
      held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
      unavailable: 'That didn’t go through. Nothing was saved.',
      invalid: 'The installation did not accept this study as entered.',
      ambiguous: 'We couldn’t confirm whether the study was created. Try again to finish securely without creating a duplicate.',
      'key-reused': 'That save request expired. Press Create study to try again.',
    },
  },

  signedOut: 'You’ve been signed out.',
  noProject: (email: string) => `You’re signed in as ${email}; ask the project owner to add that address.`,
  notAvailable: 'This installation is not available at the moment.',
  studyNotLoaded: 'This study could not be loaded.',
  /** A study that is not there and one in a project the person is not in read the same: neither is revealed. */
  noStudyHere: (email: string) => `You’re signed in as ${email}, and no study at this address is open to that account.`,
  noProjectHere: (email: string) => `You’re signed in as ${email}, and that account cannot start a study in a project at this address.`,
} as const;
