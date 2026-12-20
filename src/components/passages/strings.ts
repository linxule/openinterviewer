// Every word the passage parts show a researcher: marking a passage, its note,
// its citation and the model's reading of one interview. English only in 6.0.

import { READING_WORDS, type MarkedBy } from '@/components/ui';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const quoted = (words: string) => `“${words}”`;

/** Long chosen words are spoken by their two ends, so the person hears where the passage starts and stops. */
function spoken(words: string): string {
  const parts = words.split(/\s+/);
  return parts.length <= 40 ? words : `${parts.slice(0, 12).join(' ')} … ${parts.slice(-12).join(' ')}`;
}

/** The start of a passage's words, enough to tell it from its neighbours. */
function opening(words: string): string {
  return words.length <= 60 ? words : `${words.slice(0, words.lastIndexOf(' ', 60))}…`;
}

export const S = {
  /** A reply any write can get besides its own, in the person's terms. */
  reply: {
    forbidden: 'Your role in this project does not let you change it. Nothing was saved.',
    'not-found': 'This is no longer here. It may have been deleted.',
    held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
    unavailable: 'That didn’t go through. Nothing was saved.',
    invalid: 'That could not be saved as asked. Nothing was saved.',
    ambiguous: 'We couldn’t confirm whether that was saved.',
  },
  check: 'Check',

  mark: {
    open: 'Mark a passage',
    openSelected: 'Mark the selected words',
    openIn: (turn: number) => `Mark a passage in turn ${turn}`,
    openSelectedIn: (turn: number) => `Mark the selected words in turn ${turn}`,
    words: (turn: number) => `Words of turn ${turn}`,
    hint: 'Choose the first word, then the last.',
    markStarts: (by: MarkedBy) => (
      by.kind === 'person' ? `start of a passage marked by ${by.name}`
        : by.decision ? `start of a passage ${by.decision.kind} by ${by.decision.name}`
          : 'start of a suggested passage'
    ),
    markEnds: 'end of that passage',
    keys: 'Arrow keys move through the words and Space chooses one. Shift with an arrow key extends; up and down go by sentence.',
    whole: 'Whole answer',
    chosen: 'Chosen words',
    none: 'No words chosen yet.',
    shown: spoken,
    heard: (words: string) => `Chosen: ${quoted(spoken(words))}`,
    code: 'Code',
    noCode: 'No code',
    newCodeField: 'A new code',
    newCode: (label: string) => `${quoted(label)} is not in the codebook yet. It is added with this passage.`,
    submit: 'Mark passage',
    marking: 'Marking…',
    cancel: 'Cancel',
    marked: (turn: number, code: string | null) => `Marked in turn ${turn}, ${code ? `coded ${code}` : 'with no code'}.`,
    badSpan: 'Those words could not be marked: this answer is not stored as it is shown here. Reload the page and try again.',
    unconfirmed: 'We couldn’t confirm whether the passage was marked.',
    notMarked: 'It was not marked. Your chosen words are still here.',
    codeUnconfirmed: (label: string) => `We couldn’t confirm whether ${quoted(label)} was added to the codebook. Mark the passage again to carry on.`,
  },

  note: {
    label: (turn: number, words: string) => `Passage in turn ${turn}: ${quoted(opening(words))}`,
    unlocatedLabel: (words: string) => `Suggested passage not found in the transcript: ${quoted(opening(words))}`,
    unknownPerson: 'Name unknown',
    markedBy: (name: string) => `Marked by ${name}`,
    codeGone: 'A code no longer in the codebook',
    keep: 'Keep',
    change: 'Change',
    remove: 'Remove',
    restore: 'Restore',
    memo: 'Memo',
    save: 'Save',
    saving: 'Saving…',
    cancel: 'Cancel',
    changedFirst: (name: string) => `${name} changed this passage a moment ago. It is shown as they left it.`,
    kept: 'Kept.',
    changed: (code: string | null) => (code ? `Code changed to ${code}.` : 'Code removed.'),
    removed: 'Removed. Restore brings it back.',
    restored: 'Restored.',
  },

  index: {
    title: 'Passages in this interview',
    noCode: 'No code',
    citation: (turn: number) => `t.${turn}`,
    coordinate: (number: number, turn: number) => `Interview ${number} · turn ${turn}`,
    show: 'Show in the transcript',
    noQuestion: 'No question comes before this answer.',
  },

  reading: {
    title: 'Reading',
    none: `${READING_WORDS.none}.`,
    noModelNamed: 'a model the provider did not name',
    codebook: (version: number) => `codebook of version ${version}`,
    choose: 'Reading shown',
    option: (position: number, count: number, on: string | null, model: string | null) =>
      [`Reading ${position} of ${count}`, on, model].filter(Boolean).join(' · '),
    served: 'served as',
    nth: (position: number) => `reading ${position}`,
    noSummary: 'This reading has no summary.',
    notFound: 'Suggested, but not found in the transcript',
    get: READING_WORDS.get,
    asking: 'Asking…',
    cost: 'A new reading is made by the study’s reading model with the codebook as it stands now; earlier readings, and what you decided on them, are kept.',
    costChosen: 'A new reading is made by',
    costChosenRest: 'with the codebook as it stands now. The study’s reading model is unchanged; earlier readings, and what you decided on them, are kept.',
    chooseModel: 'Choose the model',
    modelField: 'Reading model',
    thinkingField: 'Thinking',
    unlistedModel: 'a model not in this list',
    compare: {
      choose: 'Compare with',
      title: 'Compared with',
      both: 'Both marked',
      only: 'Only',
    },
    requested: 'A new reading was asked for. It appears here when it is done.',
    checkFor: 'Check for it',
    state: {
      pending: 'A reading is being made.',
      claimed: 'A reading is being made.',
      started: 'A reading is being made.',
      complete: '',
      failed: 'The last reading failed. Nothing was added.',
      'recovery-required': 'It is not known whether the last reading ran. Nothing was added.',
      cancelled: 'The last reading was canceled.',
    },
    stateChanged: 'Someone else asked for a reading first. It is shown here.',
    limited: (seconds: number) =>
      `The installation’s limit on AI requests is reached. Try again in ${plural(Math.max(1, Math.ceil(seconds / 60)), 'minute', 'minutes')}.`,
    unconfirmed: 'We couldn’t confirm whether a reading was asked for.',
  },
};
