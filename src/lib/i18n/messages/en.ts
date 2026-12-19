// Participant-facing text: the source every translation must match key for
// key (the `Messages` type). Researcher screens stay English. Translations
// are AI-reviewed, not certified (docs/translations/).

export interface Messages {
  language: { label: string; hint: string };
  interview: {
    srInterviewer: string;
    srYou: string;
    responseLabel: string;
    placeholder: string;
    send: string;
    sendShortcut: string;
    voice: {
      start: string;
      stop: string;
      recording: (elapsed: string) => string;
      listening: string;
      transcribing: string;
      ready: string;
      starting: string;
      noText: string;
      interrupted: string;
      preparing: string;
      deviceUnavailable: string;
      review: string;
      denied: string;
      failed: string;
      unsupported: string;
      limited: string;
      unavailable: string;
    };
    /** Spoken interviewer questions: replay, and silence for the rest of the interview. */
    speech: { hearAgain: string; mute: string; unmute: string };
    /** Pointing at part of an HTML prototype to share a redacted view of it with the next answer. */
    pointing: { pointToPrototype: string; cancelPointing: string; pointedNote: string; pointingHelp: string };
  };
  /** The link's page: what a link answers, and the choice to continue an interview begun in this browser. */
  entry: {
    loading: string;
    notFound: string;
    expired: string;
    revoked: string;
    paused: string;
    unavailable: string;
    tryAgain: string;
    /** Followed by `continueOrNew`, or by `continueOnly` when the link takes no new interview. */
    started: (date: string) => string;
    continueOrNew: string;
    continueOnly: string;
    continue: string;
    startNew: string;
    startFailed: string;
    startLimited: string;
    /** The consent page was open too long to accept and has been fetched again. */
    readAgain: string;
  };
  /** The interview page. */
  conversation: {
    heading: string;
    replying: string;
    /** The state of the participant's latest answer. */
    sending: string;
    saved: string;
    retrying: string;
    notSent: string;
    sendAgain: string;
    /** Once, under the first answer. */
    savedNote: (date: string) => string;
    noReply: string;
    noOpening: string;
    askAgain: string;
    finish: string;
    /** The interview reached the model's input limit: only Finish is offered. */
    full: string;
    limited: string;
    characters: (used: string, limit: string) => string;
    tooLong: string;
    finishQuestion: string;
    finishBody: string;
    finishDraft: string;
    /** An answer whose delivery got no answer and is being tried again, or is not sent. */
    finishUnsent: string;
    keepGoing: string;
    finishFailed: string;
    leave: string;
    leaveQuestion: string;
    leaveBody: string;
    leaveConfirm: string;
    stay: string;
    leaveFailed: string;
    notOpenTitle: string;
    notOpenBody: string;
    loadFailed: string;
  };
  /** The ending screen. */
  ending: {
    thankYou: string;
    saved: string;
    endedTitle: string;
    lapsed: string;
    endedByResearcher: string;
    keptSoFar: string;
    notKept: string;
    deletedTitle: string;
    deleted: string;
    reference: string;
    /** What the reference is for. */
    referenceNote: string;
    contact: string;
  };
}

export const en: Messages = {
  language: {
    label: 'Language',
    hint: 'The consent text, the interview and this page use the language you choose.',
  },
  interview: {
    srInterviewer: 'Interviewer:',
    srYou: 'You:',
    responseLabel: 'Your response',
    placeholder: 'Take as much space as you need.',
    send: 'Send',
    sendShortcut: '⌘/Ctrl + Enter to send',
    voice: {
      ready: 'Voice input is ready. Press the microphone to speak.',
      starting: 'Starting the microphone…',
      noText: 'No text was captured. Please try again or type your answer.',
      interrupted: 'Voice input stopped unexpectedly. Please try again or type your answer.',
      preparing: 'Preparing speech on this device…',
      deviceUnavailable: 'Voice input is unavailable on this device. Please type your answer.',
      start: 'Start voice input',
      stop: 'Stop recording',
      recording: (elapsed) => `Recording ${elapsed} (up to 1:00)`,
      listening: 'Listening…',
      transcribing: 'Turning your recording into text…',
      review: 'Check the text before sending.',
      denied: 'Microphone access was blocked. Allow it in your browser, or type your answer.',
      failed: 'Your recording could not be turned into text. Please try again or type your answer.',
      unsupported: 'Voice input does not work in this browser. Please type your answer.',
      limited: 'You have recorded many answers in a short time. Please wait a little, or type your answer.',
      unavailable: 'Voice input is not available right now. Please type your answer.',
    },
    speech: {
      hearAgain: 'Hear it again',
      mute: 'Mute',
      unmute: 'Unmute',
    },
    pointing: {
      pointToPrototype: 'Point to part of the prototype',
      cancelPointing: 'Cancel',
      pointedNote: 'Attached the pointed area to your next answer.',
      pointingHelp: 'Click or tap a part of the prototype to choose it. With a keyboard, press Tab to move, Enter to choose and Escape to cancel.',
    },
  },
  entry: {
    loading: 'Opening the interview…',
    notFound: 'This link does not work. Check that you have the whole link, or ask the researcher for a new one.',
    expired: 'This link has expired.',
    revoked: 'This link no longer works.',
    paused: 'This study is not taking new participants at the moment.',
    unavailable: 'This study is briefly unavailable. Please try again in a few minutes.',
    tryAgain: 'Try again',
    started: (date) => `You started this interview on ${date}.`,
    continueOrNew: 'Continue it, or start a new one.',
    continueOnly: 'You can still continue it.',
    continue: 'Continue',
    startNew: 'Start new',
    startFailed: 'The interview could not start. Please try again.',
    startLimited: 'Too many interviews have been started from here in a short time. Please try again later.',
    readAgain: 'This page was open for a long time and has been loaded again. Please read it once more.',
  },
  conversation: {
    heading: 'Interview',
    replying: 'The interviewer is replying…',
    sending: 'Sending…',
    saved: 'Saved',
    retrying: 'Not sent yet. Trying again…',
    notSent: 'Not sent yet.',
    sendAgain: 'Send again',
    savedNote: (date) => `Your answers are saved as you send them. You can come back to this interview in this browser until ${date}.`,
    noReply: 'The interviewer could not reply. Your answer is saved.',
    noOpening: 'The interviewer could not start.',
    askAgain: 'Ask again',
    finish: 'Finish',
    full: 'Thank you. This interview has reached its length limit and cannot take another answer. Please finish it now.',
    limited: 'You have sent many answers in a short time. Please wait a little, then send again.',
    characters: (used, limit) => `${used} of ${limit} characters`,
    tooLong: 'This answer is over the limit. Shorten it to send it.',
    finishQuestion: 'Finish the interview?',
    finishBody: 'Your answers are saved and the interview ends. You cannot add to it afterwards.',
    finishDraft: 'The answer you are writing has not been sent.',
    finishUnsent: 'Your last answer has not been sent.',
    keepGoing: 'Keep going',
    finishFailed: 'The interview could not be finished just now. Your answers are saved. Please try again.',
    leave: 'Leave and delete',
    leaveQuestion: 'Leave and delete your answers?',
    leaveBody: 'Everything you have said in this interview is deleted now. This cannot be undone.',
    leaveConfirm: 'Delete my answers',
    stay: 'Stay',
    leaveFailed: 'Your answers could not be deleted just now. Please try again.',
    notOpenTitle: 'This interview is not open in this browser',
    notOpenBody: 'Open the link you were given. If you started the interview in this browser, you can continue it from there.',
    loadFailed: 'The interview could not be loaded. Please try again in a moment.',
  },
  ending: {
    thankYou: 'Thank you',
    saved: 'Your interview is saved. You can close this page.',
    endedTitle: 'This interview has ended',
    lapsed: 'This interview reached its time limit.',
    endedByResearcher: 'The researcher has ended this interview.',
    keptSoFar: 'Your answers up to this point are saved.',
    notKept: 'Your answers were not kept.',
    deletedTitle: 'Your answers have been deleted',
    deleted: 'Nothing you said in this interview was kept. You can close this page.',
    reference: 'Reference',
    referenceNote: 'Quote this reference if you write to the researcher to ask about this interview or to have it removed.',
    contact: 'Researcher contact:',
  },
};
