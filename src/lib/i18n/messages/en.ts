// Participant-facing text: the source every translation must match key for
// key (the `Messages` type). Researcher screens stay English. Translations
// are AI-reviewed, not certified (docs/translations/); the data notice is
// close to a legal text, so change it here first and re-review every language.

import type { InterviewPhase } from '@/types';

export interface Messages {
  link: {
    loading: string;
    unableTitle: string;
    checkLink: string;
    noCode: string;
    invalid: string;
    /** The installation is briefly held: try again later. */
    held: string;
    /** The study is paused or not runnable yet. */
    closed: string;
    noSession: string;
    loadFailed: string;
  };
  noSession: { title: string; body: string; cause: string };
  language: { label: string; hint: string };
  consent: {
    label: string;
    structureTitle: string;
    background: string;
    backgroundHint: string;
    coreQuestions: (count: number) => string;
    coreHint: string;
    followUps: string;
    followUpsHint: string;
    feedback: string;
    feedbackHint: string;
    dataNoticeLabel: string;
    /** Always shown in the data notice: the interviewer is an AI, run on services the researcher chose. */
    aiProcessing: string;
    controller: string;
    researcherContact: string;
    back: string;
    accept: string;
    recording: string;
    opening: string;
    returning: string;
    errors: {
      recordFailed: string;
      languageNotOffered: string;
      unavailable: string;
      reopen: string;
    };
    /** Shown when the study offers voice input; names who turns speech into text. */
    voice: { installation: string; browser: string; device: string };
  };
  interview: {
    phases: Record<InterviewPhase, string>;
    questionOf: (current: number, total: number) => string;
    finishEarly: string;
    srInterviewer: string;
    srYou: string;
    composing: string;
    completeTitle: string;
    completePreviewTitle: string;
    completeBody: string;
    completePreviewBody: string;
    continueSave: string;
    continuePreview: string;
    greetingFailed: string;
    replyFailed: string;
    /** The study was edited after this session began; the session cannot continue. */
    studyChanged: string;
    tryAgain: string;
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
  };
  finish: {
    thankYouTitle: string;
    saved: string;
    contact: string;
    turns: string;
    elapsed: string;
    consentAccepted: string;
    saveFailedTitle: string;
    saveFailedBody: string;
    backToInterview: string;
    retrySave: string;
    finalizingTitle: string;
    finalizingBody: string;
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
  defaults: {
    /** The consent text a study saves when this language's field is left blank. */
    consentText: (researchQuestion: string) => string;
    /** Rendered when the researcher wrote no thank-you text for this language. */
    thankYouText: (studyName: string) => string;
  };
}

export const en: Messages = {
  link: {
    loading: 'Loading interview...',
    unableTitle: 'Unable to Load Interview',
    checkLink: 'Please check that you have the correct link or contact the researcher.',
    noCode: 'No participant link code provided',
    invalid: 'Invalid or expired link',
    held: 'This study is briefly unavailable. Please try again in a few minutes.',
    closed: 'This study is not open at the moment. If you expected it to be open, please contact the researcher.',
    noSession: 'The participant session could not be established',
    loadFailed: 'Failed to load study configuration',
  },
  noSession: {
    title: 'This interview is not open in this tab',
    body: 'If you are taking part in a study, open the link you were given again. Answers not yet saved in this tab could not be kept.',
    cause: 'This happens when your browser cannot keep the interview for this tab, for example when storage for this site is blocked or full. Allowing it, or using another browser, avoids it.',
  },
  language: {
    label: 'Language',
    hint: 'The consent text, the interview and this page use the language you choose.',
  },
  consent: {
    label: 'Research consent',
    structureTitle: 'Interview Structure',
    background: 'Brief background questions',
    backgroundHint: 'Help us understand your context',
    coreQuestions: (count) => `${count} core question${count === 1 ? '' : 's'} about your experiences`,
    coreHint: 'The heart of the interview',
    followUps: 'The AI may ask follow-up questions',
    followUpsHint: 'To better understand your perspective',
    feedback: 'A final question for your feedback',
    feedbackHint: 'Your thoughts on the interview itself',
    dataNoticeLabel: 'Data notice:',
    aiProcessing: 'The interviewer is an AI system. Your responses are processed by AI services the researcher has chosen.',
    controller: 'The researcher is the study\'s data controller and controls its storage and retention settings. Do not include information you do not want to share. Contact the researcher for retention, access, and deletion details.',
    researcherContact: 'Researcher contact:',
    back: 'Back',
    accept: 'I consent — begin the interview',
    recording: 'Recording consent…',
    opening: 'Opening the interview…',
    returning: 'Returning to study setup…',
    errors: {
      recordFailed: 'Consent could not be recorded. Please try again.',
      languageNotOffered: 'This study is not offered in that language. Reopen the study link.',
      unavailable: 'Consent could not be recorded right now. Please try again in a moment.',
      reopen: 'This page no longer matches the study. Reopen the study link.',
    },
    voice: {
      device: 'If you use the microphone, your browser turns your speech into text on this computer and says the recording stays there. This study receives only the text you choose to send, never the recording. The first time, your browser may download a speech pack (about 60 MB).',
      installation: 'If you use the microphone, your recording is sent to Cloudflare to be turned into text by Cloudflare Workers AI. This study does not keep the recording, and you can edit the text before sending it.',
      browser: 'If you use the microphone, your browser\'s speech service turns your speech into text: in Chrome this is Google, in Safari Apple, under their own terms. You can edit the text before sending it.',
    },
  },
  interview: {
    phases: {
      background: 'Getting to know you',
      'core-questions': 'Core Questions',
      exploration: 'Exploring further',
      feedback: 'Your feedback',
      'wrap-up': 'Wrapping up',
    },
    questionOf: (current, total) => `Question ${current} of ${total}`,
    finishEarly: 'Finish early',
    srInterviewer: 'Interviewer:',
    srYou: 'You:',
    composing: 'Composing a follow-up…',
    completeTitle: 'Interview conversation complete',
    completePreviewTitle: 'Preview conversation complete',
    completeBody: 'Your responses have not been saved yet. Continue to finalize and save your interview. Keep this tab open until you see confirmation that it is safe to close.',
    completePreviewBody: 'Continue to generate the preview analysis. Preview responses will not be added to study data.',
    continueSave: 'Continue to save interview',
    continuePreview: 'Continue preview',
    greetingFailed: 'The interviewer could not start. Please try again.',
    replyFailed: 'The interviewer could not reply. Please try sending again.',
    studyChanged: 'This study was updated, so this interview cannot continue. Reopen your study link and start again.',
    tryAgain: 'Try again',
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
  },
  finish: {
    thankYouTitle: 'Thank you',
    saved: 'Your responses have been saved. It is now safe to close this tab.',
    contact: 'Questions or concerns? Contact:',
    turns: 'Turns contributed',
    elapsed: 'Elapsed',
    consentAccepted: 'Consent accepted',
    saveFailedTitle: 'We couldn\'t save your interview',
    saveFailedBody: 'Your responses are still in this tab. Keep it open and retry the save before closing.',
    backToInterview: 'Back to interview',
    retrySave: 'Retry save',
    finalizingTitle: 'Finalizing your interview',
    finalizingBody: 'We are preparing and saving your responses. Keep this tab open until you see confirmation that it is safe to close.',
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
  defaults: {
    consentText: (researchQuestion) => [
      'Thank you for participating in this research study. Your responses will be used to answer the following research question:',
      researchQuestion.trim(),
      'An AI interviewer conducts this conversation, and your responses are processed by AI services chosen by the researcher.',
      'You may stop at any time. Do you consent to participate?',
    ].join('\n\n'),
    thankYouText: (studyName) => [
      'Thank you for taking part.',
      `Your responses will be used in the study "${studyName.trim()}".`,
    ].join('\n\n'),
  },
};
