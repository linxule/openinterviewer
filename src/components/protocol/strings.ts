// Every word the Protocol place shows a researcher. The researcher interface is
// English in 6.0; gathering its words here keeps a later translation contained.
// Participant words are never here: they are the study's own, or come from
// the protocol's starting texts.

import { LANGUAGE_ENGLISH_NAMES, type InterviewLanguage } from '@/lib/i18n/languages';
import type { Job } from '@/lib/protocol/types';
import type { GuideItem } from '@/lib/protocol/types';
import type { VoiceInputMode } from '@/types';

const languageName = (language: InterviewLanguage) => LANGUAGE_ENGLISH_NAMES[language].replace(/ \(.*\)$/, '');
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const S = {
  heading: 'Protocol',
  languageName,

  version: {
    notSaved: 'Not saved yet',
    startedFrom: (number: number) => `Your draft started from version ${number}`,
  },


  actions: {
    tryIt: 'Try it',
    save: 'Save',
    saving: 'Saving…',
    done: 'Done',
    moveUp: 'Move up',
    moveDown: 'Move down',
    remove: 'Remove',
    undo: 'Undo',
    showMe: 'Show me',
    discard: 'Discard them',
    discardChanges: 'Discard changes',
    check: 'Check',
    tryAgain: 'Try again',
  },

  status: {
    unsaved: 'Unsaved changes',
    keptInTab: 'Unsaved changes · kept in this tab until you save',
    notKept: 'Unsaved changes · this browser could not keep a copy, so they are lost if you close the tab',
    noChanges: 'No unsaved changes',
  },

  list: {
    position: (index: number, count: number) => `${index + 1} of ${count}`,
    moved: (index: number, count: number) => `Moved to position ${index + 1} of ${count}.`,
    removed: (what: string) => `Removed ${what}.`,
    removedAnnounce: (what: string) => `Removed ${what}. Undo brings it back.`,
    moveControl: (direction: 'up' | 'down', what: string) => `${direction === 'up' ? 'Move up' : 'Move down'}, ${what}`,
    removeControl: (what: string) => `Remove, ${what}`,
    open: (what: string) => `Edit ${what}`,
    restored: 'Brought back.',
  },

  models: {
    title: 'Models',
    allSame: (label: string) => `The interviewer and every reading use ${label}.`,
    one: {
      interview: (label: string) => `The interviewer uses ${label}.`,
      reading: (label: string) => `Reading each interview uses ${label}.`,
      crossCase: (label: string) => `Comparing interviews uses ${label}.`,
      explore: (label: string) => `Answering your questions about transcripts uses ${label}.`,
    } satisfies Record<Job, (label: string) => string>,
    chooseFor: {
      all: 'Model for everything',
      interview: 'Interviewer model',
      reading: 'Reading model',
      crossCase: 'Comparison model',
      explore: 'Questions model',
    } satisfies Record<Job | 'all', string>,
    change: 'Change',
    eachPart: 'Choose a model for each part',
    oneForAll: 'Use one model for everything',
    other: 'A model not listed',
    otherProvider: 'Service',
    otherId: 'Model identifier',
    otherIdHint: 'Exactly as the service names it.',
    unlisted: 'a model not in this list',
  },

  consent: {
    title: 'Consent page',
    intro: 'What a participant reads and accepts before the interview starts.',
    label: 'Page label',
    accept: 'Accept button',
    block: (index: number) => `consent block ${index + 1}`,
    blockField: 'Block text',
    noText: (language: InterviewLanguage) => `No ${languageName(language)} text yet`,
    add: 'Add a block',
    ownText: 'Your own text',
    toGuide: 'Move to the guide',
    preview: 'What a participant reads',
    showPreview: 'Show what a participant reads',
    hidePreview: 'Hide what a participant reads',
    gap: (language: InterviewLanguage) => `No ${languageName(language)} text for this block`,
    gapPart: (what: string, language: InterviewLanguage) => `No ${languageName(language)} ${what}`,
  },

  showing: 'Showing',

  guide: {
    title: 'Interview guide',
    intro: 'Given to the interviewer as what to ask, in this order. The interviewer words each question in the conversation.',
    kind: {
      opening: 'Opening',
      question: 'Question',
      closing: 'Closing',
      profile: 'Ask about',
    } satisfies Record<GuideItem['kind'], string>,
    item: (index: number) => `guide item ${index + 1}`,
    kindField: 'Kind',
    textField: 'What to ask',
    probesField: 'Probes',
    oneLine: 'One per line.',
    probes: 'Probes',
    profileLabel: 'What to find out',
    profileHint: 'What counts as an answer',
    profileRequired: 'Ask before the interview ends',
    profileOptions: 'Answer options',
    profileOptionsHint: 'One per line. Leave empty for an open answer.',
    add: 'Add to the guide',
    toConsent: 'Move to the consent page',
  },

  paste: {
    consent: 'Paste your consent text',
    consentHint: (language: InterviewLanguage) =>
      `Each paragraph becomes a block, in ${languageName(language)}, in the order you pasted. Nothing is reworded.`,
    guide: 'Paste your interview guide',
    guideHint: 'Each line becomes a question, in the order you pasted. Nothing is reworded.',
    field: 'Text to paste',
    add: 'Add to this section',
    cancel: 'Cancel',
    addedConsent: (count: number) => `Added ${plural(count, 'block', 'blocks')} to the consent page.`,
    addedGuide: (count: number) => `Added ${plural(count, 'item', 'items')} to the guide.`,
  },

  instructions: {
    title: 'Interviewer instructions',
    intro: 'How to ask, in your words. The interviewer reads these before the guide.',
    block: (index: number) => `instruction ${index + 1}`,
    titleField: 'Title',
    textField: 'Instruction',
    add: 'Add instructions',
    ownText: 'Your own instruction',
  },

  thankYou: {
    title: 'Thank-you page',
    intro: 'What a participant reads when the interview ends.',
    field: 'Thank-you text',
    contact: 'Contact',
    contactHint: 'Your address, shown on this page.',
    preview: 'What a participant reads at the end',
    noText: (language: InterviewLanguage) => `No ${languageName(language)} text yet`,
  },

  about: {
    title: 'About this study',
    intro: 'Given to the interviewer and to readings. Participants see only the name, as the consent page heading.',
    name: 'Study name',
    colour: 'Colour',
    researchQuestion: 'Research question',
    description: 'Description',
    topics: 'Topics',
    topic: (index: number) => `topic ${index + 1}`,
    topicField: 'Topic',
    addTopic: 'Add a topic',
    summary: (researchQuestion: string) => researchQuestion.trim() === '' ? 'No research question yet.' : researchQuestion.trim(),
  },

  codebook: {
    title: 'Codebook',
    intro: 'The codes a reading may give a passage. Participants see no change when it changes.',
    empty: 'No codes yet.',
    code: (index: number) => `code ${index + 1}`,
    label: 'Code',
    definition: 'Definition (optional)',
    add: 'Add a code',
    summary: (labels: string[]) => (labels.length === 0 ? 'No codes yet.' : `${plural(labels.length, 'code', 'codes')}: ${labels.join(', ')}`),
  },

  settings: {
    title: 'Settings',
    languages: 'Languages',
    languagesIntro: 'The languages a participant can choose. The first is where the page opens.',
    language: (index: number) => `language ${index + 1}`,
    addLanguage: 'Add a language',
    chooseLanguage: 'Language to add',
    reasoning: 'Interviewer thinking',
    reasoningLevel: { low: 'Briefly: quicker replies', medium: 'Longer: slower, more considered replies' },
    reasoningShort: { low: 'brief thinking', medium: 'longer thinking' },
    voice: 'Speaking instead of typing',
    voiceShort: {
      off: 'participants type',
      installation: 'speech turned into text by Cloudflare',
      browser: 'speech turned into text by the browser',
      device: 'speech turned into text on the computer',
    } satisfies Record<VoiceInputMode, string>,
    voiceMode: {
      off: 'Off: participants type',
      installation: 'Cloudflare turns speech into text',
      browser: 'The participant’s browser turns speech into text',
      device: 'Speech is turned into text on the participant’s computer',
    } satisfies Record<VoiceInputMode, string>,
    unfinished: 'Unfinished interviews',
    unfinishedMode: {
      discard: 'Discard what was said if someone stops partway',
      keep: 'Keep what they said, marked Unfinished',
    },
    unfinishedShort: { discard: 'unfinished interviews discarded', keep: 'unfinished interviews kept' },
    sentence: 'The matching sentence for the consent page:',
    addSentence: 'Add this sentence to the consent page',
    addedSentence: (index: number) => `Added as block ${index + 1}.`,
    reading: 'Reading',
    focus: 'Reading instructions',
    focusHint: 'What a reading is asked to do with each interview.',
    readingLanguage: 'Reading language',
  },

  save: {
    saved: (number: number) => `Saved as version ${number}. Anyone opening the participant link now will see this version.`,
    usingSaved: (number: number) => `Showing version ${number} as it was saved. Your draft was discarded.`,
    missing: (count: number, languages: InterviewLanguage[]) =>
      `Add ${languages.map(languageName).join(' and ')} text for ${plural(count, 'part', 'parts')}, or stop offering ${languages.length === 1 ? languageName(languages[0]) : 'those languages'}.`,
    other: (count: number) => `${plural(count, 'part', 'parts')} of this protocol can't be saved as written.`,
    problem: {
      tooLong: (max: number) => `longer than ${max.toLocaleString('en')} characters`,
      tooMany: (max: number) => `more than ${max.toLocaleString('en')} items`,
      tooLarge: 'The protocol is too large to save.',
      duplicate: 'uses the same id as another item',
      noLanguages: 'Choose at least one language.',
      invalid: 'is not something this field can hold',
    },
    forbidden: 'Your role in this project no longer lets you save. Your changes are still on this page.',
    notFound: 'There is no study at this address. It may have been deleted.',
    held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
    unavailable: 'That didn’t go through. Nothing was saved.',
    invalid: 'The installation did not accept this version as it is written. Nothing was saved.',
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
    noun: { block: 'block', item: 'item', code: 'code' },
    useSaved: 'Use saved version',
    saveMine: 'Save my draft as the next version',
    same: 'Your draft and the saved version say the same thing.',
    lists: 'Where they differ',
  },

  versions: {
    title: 'Versions',
    intro: 'Each save is a version. An interview keeps the version it started under.',
    summary: (count: number) => (count === 1 ? 'One version.' : `${count} versions.`),
    loading: 'Getting the versions…',
    failed: 'The versions could not be listed just now.',
    list: 'Versions of this protocol',
    row: (number: number) => `Version ${number}`,
    current: 'current',
    by: (name: string) => `saved by ${name}`,
    upgrade: 'written by the upgrade to 6.0',
    interviews: (count: number) => `${count} ${count === 1 ? 'interview' : 'interviews'}`,
    inProgress: (count: number) => `${count} in progress`,
    heading: (number: number) => `Protocol, version ${number}`,
    asItStood: (current: number) => `The current version is ${current}. An earlier version stays as it was saved and cannot be changed.`,
    back: 'Back to the current version',
    notThere: (number: number) => `There is no version ${number} of this study.`,
    readFailed: 'This version could not be opened just now.',
  },

  practice: {
    band: 'This is a practice interview. It uses the study’s model and won’t appear in Interviews.',
    back: 'Back to the protocol',
    answer: 'Your answer',
    send: 'Send',
    finish: 'Finish',
    waiting: 'The interviewer is replying…',
    failed: 'The interviewer could not reply.',
    askAgain: 'Ask again',
    refused: 'This draft can’t be tried as written.',
    limited: 'The installation’s limit on AI requests is reached. Try again later.',
    again: 'Start the practice again',
  },
};
