// Every word the Interviews place shows a researcher: the list, its search,
// transcript import and the interview page. English only in 6.0. A
// participant's and an interviewer's words are never here: they are the
// transcript's own.

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const joinNumbers = (numbers: readonly number[]): string => {
  const sorted = [...numbers].sort((a, b) => a - b);
  if (sorted.length <= 1) return sorted.map(String).join('');
  return `${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`;
};

const batchSummary = (numbers: readonly number[]): string => {
  const count = numbers.length;
  if (count <= 4) return `${plural(count, 'transcript', 'transcripts')} (Interviews ${joinNumbers(numbers)})`;
  return plural(count, 'transcript', 'transcripts');
};

export const S = {
  interview: (number: number) => `Interview ${number}`,
  /** A 5.x interview's record does not say how it ended. */
  endingUnknown: 'Ending unknown',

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
    readingStatus: {
      ready: 'Reading ready',
      running: 'Reading running',
      failed: 'Reading failed',
      none: 'No reading yet',
    },
    readyCount: (ready: number) => `${plural(ready, 'reading', 'readings')} ready`,
    runningCount: (running: number) => `${plural(running, 'reading', 'readings')} running`,
    unreadCount: (unread: number) => `${unread} unread`,
    failedCount: (failed: number) => `${failed} failed`,
    getUnreadReadings: (count: number) =>
      count === 1 ? 'Get reading for 1 unread interview' : `Get readings for ${count} unread interviews`,
    requestingReadings: (current: number, total: number) => `Requesting ${current} of ${total}…`,
    readingsRequested: (count: number) =>
      count === 1 ? 'Asked for a reading for 1 interview.' : `Asked for readings for ${count} interviews.`,
    readingsLimited: (requested: number, remaining: number, seconds: number) => {
      const minutes = plural(Math.max(1, Math.ceil(seconds / 60)), 'minute', 'minutes');
      if (requested > 0) {
        return `Asked for ${plural(requested, 'reading', 'readings')}. The installation’s limit on AI requests was reached, so ${plural(remaining, 'reading was', 'readings were')} not started — try again in ${minutes}.`;
      }
      return `The installation’s limit on AI requests is reached, so ${remaining === 1 ? 'no reading was' : 'no readings were'} started — try again in ${minutes}.`;
    },
    readingsFailed: (requested: number, failed: number) => {
      if (requested > 0) {
        return `Asked for ${plural(requested, 'reading', 'readings')}. ${plural(failed, 'reading', 'readings')} could not be started yet — try again in a moment.`;
      }
      return `${failed === 1 ? 'A reading' : 'Readings'} could not be started yet — try again in a moment.`;
    },
    readingsHeld: (requested: number) =>
      requested > 0
        ? `Asked for ${plural(requested, 'reading', 'readings')} before the installation paused for maintenance. Try again in a few minutes.`
        : 'The installation is not taking changes at the moment. Try again in a few minutes.',
    readingsForbidden: 'Your role in this project does not let you ask for readings.',
  },

  import: {
    open: 'Import transcript',
    title: 'Import a transcript',
    intro: 'Add an interview conducted in person, on a call or in the field. Map each speaker so participant answers can be marked, read and exported alongside other interviews.',
    file: 'Transcript file',
    fileHint: 'Optional. Supports .vtt, .srt, .md, .txt, .docx, .json and .jsonl.',
    fileUnreadable: 'This file could not be read as text.',
    selectedFiles: 'Selected files',
    filesCount: (count: number) => plural(count, 'file', 'files'),
    usePastedText: 'Use pasted text instead',
    removeFile: 'Remove',
    removeFileLabel: (fileName: string) => `Remove ${fileName}`,
    text: 'Transcript text',
    textHint: 'Paste speaker-labeled lines (such as “Interviewer: …” and “Participant: …”), subtitles or JSON turns.',
    textPlaceholder: 'Interviewer: Walk me through what happened.\nParticipant: Around midnight we switched to paper charts.',
    speakersHeading: 'Speakers found',
    roleFor: (speaker: string) => `Role for ${speaker}`,
    roles: {
      interviewer: 'Interviewer',
      participant: 'Participant',
      omit: 'Leave out',
    },
    turns: (count: number) => plural(count, 'turn', 'turns'),
    summary: (turns: number, participantTurns: number) =>
      `${plural(turns, 'turn', 'turns')} to import · ${plural(participantTurns, 'participant turn', 'participant turns')}`,
    language: 'Interview language',
    sourceLabel: 'Source note',
    sourceHint: 'Optional, such as a file name or field recording note.',
    conductedAt: 'Date conducted',
    conductedHint: 'Leave blank if unknown. The import date is always recorded.',
    conductedInvalid: 'Enter a valid calendar date (YYYY-MM-DD), or leave it blank.',
    afterImport: 'First reading',
    afterImportOptions: {
      none: 'Import only',
      reading: 'Get a reading after importing',
    },
    submit: 'Import transcript',
    submitBatch: (count: number) => (count === 1 ? 'Import transcript' : `Import ${count} transcripts`),
    submitting: 'Importing…',
    submittingBatch: (current: number, total: number) => `Importing ${current} of ${total}…`,
    cancel: 'Cancel',
    transcriptTooLong: (maxChars: number, actualChars: number) =>
      `Transcript exceeds the ${maxChars.toLocaleString('en-US')}-character limit (${actualChars.toLocaleString('en-US')} characters).`,
    imported: (number: number) => `Imported Interview ${number}.`,
    importedWithReading: (number: number) => `Imported Interview ${number} and asked for a reading.`,
    importedReadingLimited: (number: number, seconds: number) =>
      `Imported Interview ${number}. The installation’s limit on AI requests is reached, so no reading was started — try again on its page in ${plural(Math.max(1, Math.ceil(seconds / 60)), 'minute', 'minutes')}.`,
    importedReadingFailed: (number: number) =>
      `Imported Interview ${number}. A reading could not be started yet — you can ask for one on its page.`,
    importedBatch: (numbers: readonly number[]) => `Imported ${batchSummary(numbers)}.`,
    importedBatchWithReadings: (numbers: readonly number[]) =>
      `Imported ${batchSummary(numbers)} and asked for readings.`,
    importedBatchReadingLimited: (
      numbers: readonly number[],
      requested: number,
      notStarted: number,
      seconds: number,
    ) => {
      const minutes = plural(Math.max(1, Math.ceil(seconds / 60)), 'minute', 'minutes');
      if (requested > 0) {
        return `Imported ${batchSummary(numbers)} and asked for ${plural(requested, 'reading', 'readings')}. The installation’s limit on AI requests was reached, so ${plural(notStarted, 'reading was', 'readings were')} not started — try again on ${notStarted === 1 ? 'its page' : 'their pages'} in ${minutes}.`;
      }
      return `Imported ${batchSummary(numbers)}. The installation’s limit on AI requests is reached, so no readings were started — try again on their pages in ${minutes}.`;
    },
    importedBatchReadingFailed: (numbers: readonly number[], requested: number, failed: number) => {
      if (requested > 0) {
        return `Imported ${batchSummary(numbers)} and asked for ${plural(requested, 'reading', 'readings')}. ${plural(failed, 'reading', 'readings')} could not be started yet — you can ask for ${failed === 1 ? 'one on its page' : 'them on their pages'}.`;
      }
      return `Imported ${batchSummary(numbers)}. Readings could not be started yet — you can ask for them on their pages.`;
    },
    openInterview: (number: number) => `Open Interview ${number}`,
    unconfirmed: 'We couldn’t confirm whether the transcript was imported. Check the list below, or press Import transcript again to retry safely.',
    keyReused: 'This import conflicted with an earlier attempt. Press Import transcript again.',
    batchStopped: (importedCount: number, fileName: string, reason: string) =>
      importedCount > 0
        ? `Imported ${plural(importedCount, 'transcript', 'transcripts')} before stopping on ${fileName}: ${reason}`
        : `Stopped on ${fileName}: ${reason}`,
    batchStoppedReadingsRequested: (requested: number) =>
      `Asked for ${plural(requested, 'reading', 'readings')}.`,
    batchStoppedReadingLimited: (requested: number, notStarted: number, seconds: number) => {
      const minutes = plural(Math.max(1, Math.ceil(seconds / 60)), 'minute', 'minutes');
      if (requested > 0) {
        return `Asked for ${plural(requested, 'reading', 'readings')}. The installation’s limit on AI requests was reached, so ${plural(notStarted, 'reading was', 'readings were')} not started — try again on ${notStarted === 1 ? 'its page' : 'their pages'} in ${minutes}.`;
      }
      return `The installation’s limit on AI requests is reached, so ${notStarted === 1 ? 'no reading was' : 'no readings were'} started — try again on ${notStarted === 1 ? 'its page' : 'their pages'} in ${minutes}.`;
    },
    batchStoppedReadingFailed: (requested: number, failed: number) => {
      if (requested > 0) {
        return `Asked for ${plural(requested, 'reading', 'readings')}. ${plural(failed, 'reading', 'readings')} could not be started yet — you can ask for ${failed === 1 ? 'one on its page' : 'them on their pages'}.`;
      }
      return `${failed === 1 ? 'A reading' : 'Readings'} could not be started yet — you can ask for ${failed === 1 ? 'one on its page' : 'them on their pages'}.`;
    },
    batchReason: {
      ambiguous:
        'we couldn’t confirm whether it was imported. Check the list below, or try importing the remaining files again to retry safely.',
      'key-reused': 'this import conflicted with an earlier attempt. Try importing the remaining files again.',
      forbidden: 'your role in this project does not let you import transcripts.',
      'not-found': 'there is no study at this address.',
      held: 'the installation is not taking changes at the moment. Try again in a few minutes.',
      unavailable: 'that didn’t go through. Try importing the remaining files again.',
      invalid: 'that transcript could not be imported as given.',
    },
    reply: {
      forbidden: 'Your role in this project does not let you import transcripts. Nothing was saved.',
      'not-found': 'There is no study at this address. Nothing was saved.',
      held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
      unavailable: 'That didn’t go through. Nothing was saved.',
      invalid: 'That transcript could not be imported as given. Nothing was saved.',
    },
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
    audio: {
      attach: 'Attach local audio',
      replace: 'Replace audio',
      detach: 'Detach audio',
      label: 'Recording',
      attached: (name: string) => `Attached ${name}. Stays in this browser only and clears on reload.`,
      detached: (name: string) => `Detached ${name}.`,
      seek: (time: string, turn: number) => `Play from ${time}, turn ${turn}`,
    },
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

  importedRecord: {
    origin: 'Imported',
    importedBy: (name: string) => `Imported by ${name}`,
    conducted: 'conducted',
    speakerLabel: (role: 'interviewer' | 'participant', speaker: string) =>
      `${role === 'interviewer' ? 'Interviewer' : 'Participant'} (${speaker})`,
  },
};
