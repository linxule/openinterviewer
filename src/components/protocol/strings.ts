// Every word the Interview protocol place shows a researcher. The researcher
// interface is English in 6.x; gathering its words here keeps a later
// translation contained. Participant words are never here: they are the study's
// own, or come from the protocol's starting texts.

import { languageName, type InterviewLanguage } from '@/lib/i18n/languages';
import type { GuideItem, Job } from '@/lib/protocol/types';
import type { InterviewerVoiceMode, VoiceInputMode } from '@/types';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface OptionCopy {
  readonly label: string;
  readonly description?: string;
}

export const optionWords = (option: OptionCopy): string =>
  option.description ? `${option.label} · ${option.description}` : option.label;

export const S = {
  heading: 'Interview protocol',

  version: {
    notSaved: 'Not saved yet',
    startedFrom: (number: number) => `Your draft started from version ${number}`,
  },

  framing: {
    noQuestion: 'No research question yet.',
    editOnOverview: 'Edit on Overview',
    addOnOverview: 'Add on Overview',
  },

  actions: {
    tryIt: 'Try interview',
    downloadMarkdown: 'Download protocol (.md)',
    continue: 'Continue',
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
    title: 'Interviewer model',
    one: {
      interview: (label: string) => `The interviewer uses ${label}.`,
      reading: (label: string) => `Reading each interview uses ${label}.`,
      crossCase: (label: string) => `Comparing interviews uses ${label}.`,
      explore: (label: string) => `Answering your questions about transcripts uses ${label}.`,
    } satisfies Record<Job, (label: string) => string>,
    chooseFor: {
      interview: 'Interviewer model',
    },
    change: 'Change',
    other: 'A model not listed',
    otherProvider: 'Service',
    otherId: 'Model identifier',
    unlisted: 'a model not in this list',
  },

  consentStage: {
    title: 'Participant consent and ending',
    intro: 'The languages participants can choose, what they read and accept before starting, and what they read when the interview ends.',
    blocksCount: (count: number) => plural(count, 'consent block', 'consent blocks'),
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
    intro: 'Given to the interviewer as what to ask or explore, in this order. Questions are asked in turn; aspects are explored as the conversation leads.',
    empty: 'No items in the guide yet.',
    itemsCount: (count: number) => plural(count, 'item', 'items'),
    preview: 'Protocol preview',
    untitledItem: 'Untitled item',
    required: 'required',
    optional: 'optional',
    kind: {
      opening: 'Opening',
      question: 'Question',
      aspect: 'Aspect',
      closing: 'Closing',
      profile: 'Ask about',
    } satisfies Record<GuideItem['kind'], string>,
    item: (index: number) => `guide item ${index + 1}`,
    kindField: 'Kind',
    textField: 'What to ask',
    aspectTextField: 'What to explore',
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

  interviewerStage: {
    title: 'Live AI interviewer',
    intro: 'How the interviewer asks questions, which model conducts the conversation, and how long it thinks before replying.',
    instructionsCount: (count: number) => plural(count, 'instruction', 'instructions'),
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
    preview: 'What a participant reads at the end',
    showPreview: 'Show what a participant reads at the end',
    hidePreview: 'Hide what a participant reads at the end',
    noText: (language: InterviewLanguage) => `No ${languageName(language)} text yet`,
  },

  about: {
    title: 'About this study',
    name: 'Study name',
    color: 'Color',
    researchQuestion: 'Research question',
    description: 'Description',
    topics: 'Topics',
  },

  stimulus: {
    title: 'Prototype or stimulus',
    intro: 'An interactive prototype or web address shown beside the interview. Milestones it reports travel with the next answer.',
    none: 'None.',
    untitled: 'Untitled prototype',
    mode: 'Prototype source',
    modeOption: {
      off: 'Off',
      url: 'Web address (HTTPS)',
      html: 'HTML prototype',
    },
    sourceShort: {
      url: 'web address',
      html: 'HTML prototype',
    },
    titleField: 'Title',
    taskField: 'Task (optional)',
    urlField: 'Web address',
    urlHint: 'Must begin with https:// and point to another site.',
    urlError: 'Enter an https:// address without sign-in details.',
    sameOriginError: 'Enter an address on another site, not this installation.',
    fileField: 'HTML file',
    fileHint: 'A single .html file up to 1 MiB. Runs in an isolated sandbox.',
    uploading: 'Uploading HTML prototype…',
    attached: (name: string) => `Attached ${name}.`,
    storedFact: (sha256: string) => `SHA-256 ${sha256.slice(0, 12)}`,
    noFileYet: 'No HTML file attached yet.',
    uploadTooLarge: 'The HTML file must be 1 MiB or smaller.',
    uploadEmpty: 'The HTML file is empty.',
    uploadForbidden: 'Your role in this project does not let you upload a prototype.',
    uploadHeld: 'The installation is not taking changes right now. Try again in a few minutes.',
    uploadFailed: 'The HTML file could not be stored just now. Try again.',
    observeLabel: 'Observe prototype interactions',
    observeHint: 'The interviewer is told about button presses, screen changes, pauses and the parts a participant points out on screen. Words typed into the prototype’s fields are not recorded.',
    observeState: { on: 'On', off: 'Off' },
  },

  codebook: {
    title: 'Codebook',
  },

  voiceStage: {
    title: 'Voice and unfinished interviews',
    intro: 'How participants and the interviewer speak, and what happens when someone stops before the end.',
  },

  settings: {
    title: 'Settings',
    languages: 'Languages',
    languagesIntro: 'The languages a participant can choose. The first is where the page opens.',
    language: (index: number) => `language ${index + 1}`,
    addLanguage: 'Add a language',
    chooseLanguage: 'Language to add',
    reasoning: 'Interviewer thinking',
    reasoningLevel: {
      none: { label: 'None', description: 'No thinking before replying' },
      minimal: { label: 'Minimal', description: 'Minimal thinking before replying' },
      low: { label: 'Briefly', description: 'Quicker replies' },
      medium: { label: 'Longer', description: 'Slower, more considered replies' },
      high: { label: 'High', description: 'Deep thinking before replying' },
      xhigh: { label: 'XHigh', description: 'Extra-high thinking before replying' },
      max: { label: 'Max', description: 'Maximum thinking before replying' },
    },
    reasoningShort: {
      none: 'no thinking',
      minimal: 'minimal thinking',
      low: 'brief thinking',
      medium: 'longer thinking',
      high: 'high thinking',
      xhigh: 'xhigh thinking',
      max: 'max thinking',
    },
    voice: 'Speaking instead of typing',
    voiceShort: {
      off: 'participants type',
      installation: 'speech turned into text by Cloudflare',
      provider: 'speech turned into text by the study’s AI provider',
      browser: 'speech turned into text by the browser',
      device: 'speech turned into text on the computer',
    } satisfies Record<VoiceInputMode, string>,
    voiceMode: {
      off: { label: 'Off', description: 'Participants type' },
      installation: { label: 'Cloudflare', description: 'Installation turns speech into text' },
      provider: { label: 'Study’s AI provider', description: 'AI provider turns speech into text' },
      browser: { label: 'Participant’s browser', description: 'Browser turns speech into text' },
      device: { label: 'Participant’s computer', description: 'Speech stays on their computer' },
    } satisfies Record<VoiceInputMode, OptionCopy>,
    interviewerVoice: 'Spoken interviewer questions',
    interviewerVoiceMode: {
      off: { label: 'Off', description: 'Text only' },
      provider: { label: 'AI voice service', description: 'Questions spoken aloud' },
      device: { label: 'Participant’s browser', description: 'Spoken aloud on their computer' },
    } satisfies Record<InterviewerVoiceMode, OptionCopy>,
    interviewerVoiceSummary: {
      off: 'questions shown as text',
      provider: 'questions spoken by an AI voice service',
      device: 'questions spoken by the browser',
    } satisfies Record<InterviewerVoiceMode, string>,
    unfinished: 'Unfinished interviews',
    unfinishedMode: {
      discard: { label: 'Discard', description: 'Delete what was said if someone stops partway' },
      keep: { label: 'Keep', description: 'Keep what they said, marked Unfinished' },
    },
    unfinishedShort: { discard: 'unfinished interviews discarded', keep: 'unfinished interviews kept' },
    sentence: 'The matching sentence for the consent page:',
    addSentence: 'Add this sentence to the consent page',
    addedSentence: (index: number) => `Added as block ${index + 1}.`,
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
    noun: { block: 'block', item: 'item' },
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
    heading: (number: number) => `Interview protocol, version ${number}`,
    asItStood: (current: number) => `The current version is ${current}. An earlier version stays as it was saved and cannot be changed.`,
    back: 'Back to the current version',
    notThere: (number: number) => `There is no version ${number} of this study.`,
    readFailed: 'This version could not be opened just now.',
  },

  practice: {
    band: 'This is a practice interview. It uses the study’s model and won’t appear in Interviews.',
    back: 'Back to the protocol',
    page: 'What a participant sees',
    finish: 'Finish',
    waiting: 'The interviewer is replying…',
    failed: 'The interviewer could not reply.',
    askAgain: 'Ask again',
    refused: 'This draft can’t be tried as written.',
    limited: 'The installation’s limit on AI requests is reached. Try again later.',
    again: 'Start the practice again',
    hearAgain: 'Hear it again',
    mute: 'Mute',
    notSpoken: 'The question could not be spoken just now.',
    noDeviceVoice: (language: InterviewLanguage) =>
      `This browser has no voice of its own for ${languageName(language)}, so the questions are shown as text only.`,
  },
};
