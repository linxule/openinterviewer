import type { AIBehavior, StudyConfig } from '@/types';
import { consentTextFor, studyLanguages, thankYouTextFor, type InterviewLanguage } from '@/lib/i18n/languages';
import { conversationEffort } from '@/lib/providers/effort';
import { DEFAULT_READING_FOCUS, QUESTION_WORDING } from './startingTexts';
import { JOBS, type GuideItem, type LocalizedText, type ModelChoice, type Protocol } from './types';
import { V5_CONSENT, V5_CORE_QUESTIONS, V5_THANK_YOU } from './v5Words';

// What 5.4 told the interviewer, as instructions the researcher can read and
// own: plain titles, and 5.4's own sentences apart from the words that named
// its prompt's machinery (phases, "profile fields", "script").

const FOLLOW_UP: Record<AIBehavior, string> = {
  structured: `- Prioritize brevity and getting through the guide
- Ask only clarifying follow-ups (0-1 per question)
- Redirect tangents briefly: "Let's come back to..."`,
  standard: `- Balance getting through the guide with natural conversation
- Follow up once or twice on key insights, then move on
- Note interesting tangents to come back to once the questions are covered`,
  exploratory: `- Prioritize depth over coverage
- Follow emotional threads and probe underlying motivations (3+ follow-ups if rich)
- Chase interesting tangents immediately if relevant
- Treat the questions as a guide, not a checklist`,
};

const ORDER = `- Ask about the background details naturally, one question at a time. If an answer is vague, ask one clarifying follow-up. If they decline, mark it as refused and move on. Stay with the background until the required details are given or declined.
- Then work through the remaining questions. Weave them naturally - don't follow strict order. Probe deeper on interesting responses.`;

function opening(questionCount: number, firstRequiredLabel: string | undefined): string {
  return `In one or two brief sentences, thank them for taking part and say there will be about ${questionCount} main questions. Then ask one plain, open question about their ${firstRequiredLabel?.toLowerCase() || 'background'} and context, without praising or evaluating, so that it does not feel like a form.`;
}

const CLOSING_QUESTIONS = [
  'Is there anything else about what we have talked about that you\'d like to explore or share?',
  'As a final question - do you have any feedback for the researchers about this study or interview experience?',
];

/**
 * A 5.x study as blocks: every word its 5.4 consent page showed, in every
 * language it offered, and the instructions its interviewer was sent, stored
 * as the study's own text. The time estimate 5.4 once showed is not carried.
 * Every job runs on `model`, which the caller reads from the study (a 5.x study
 * may name none) and never this function.
 */
export function upgradeProtocol(
  config: StudyConfig,
  options: { model: ModelChoice; readingLanguage: InterviewLanguage },
): Protocol {
  const [first, ...rest] = studyLanguages(config);
  const languages: Protocol['languages'] = [first, ...rest];
  const each = (words: (language: InterviewLanguage) => string): LocalizedText =>
    Object.fromEntries(languages.map((language) => [language, words(language)]));
  const voice = config.voiceInput ?? 'off';
  const contact = config.researcherContact;

  const blocks: LocalizedText[] = [
    each((language) => consentTextFor(config, language)),
    each((language) => {
      const m = V5_CONSENT[language];
      return [
        m.structureTitle,
        `1. ${m.background}\n${m.backgroundHint}`,
        `2. ${V5_CORE_QUESTIONS[language](config.coreQuestions.length)}\n${m.coreHint}`,
        `3. ${m.followUps}\n${m.followUpsHint}`,
        `4. ${m.feedback}\n${m.feedbackHint}`,
      ].join('\n\n');
    }),
    each((language) => `${V5_CONSENT[language].dataNoticeLabel} ${V5_CONSENT[language].aiProcessing}`),
    ...(voice === 'off' ? [] : [each((language) => V5_CONSENT[language].voice[voice])]),
    each((language) => V5_CONSENT[language].controller),
    ...(contact ? [each((language) => `${V5_CONSENT[language].researcherContact} ${contact}`)] : []),
  ];

  // Profile items keep their 5.x field ids; the other items take ids no profile field already has.
  const taken = new Set(config.profileSchema.map((field) => field.id));
  const freeId = (wanted: string) => {
    let id = wanted;
    while (taken.has(id)) id = `${id}-x`;
    taken.add(id);
    return id;
  };
  const firstRequired = config.profileSchema.find((field) => field.required);
  const guide: GuideItem[] = [
    { id: freeId('opening'), kind: 'opening', text: opening(config.coreQuestions.length, firstRequired?.label), probes: [] },
    ...config.profileSchema.map(({ id, ...field }): GuideItem => ({ id, kind: 'profile', field })),
    ...config.coreQuestions.map((text, index): GuideItem => ({ id: freeId(`question-${index + 1}`), kind: 'question', text, probes: [] })),
    ...CLOSING_QUESTIONS.map((text, index): GuideItem => ({ id: freeId(`closing-${index + 1}`), kind: 'closing', text, probes: [] })),
  ];

  return {
    name: config.name,
    description: config.description,
    researchQuestion: config.researchQuestion,
    topicAreas: [...config.topicAreas],
    languages,
    consent: {
      label: each((language) => V5_CONSENT[language].label),
      blocks: blocks.map((text) => ({ text })),
      acceptLabel: each((language) => V5_CONSENT[language].accept),
    },
    guide,
    instructions: [
      { title: 'How to ask', text: QUESTION_WORDING },
      { title: 'How far to follow up', text: FOLLOW_UP[config.aiBehavior] },
      { title: 'Order of the interview', text: ORDER },
      ...(config.interviewerInstructions ? [{ title: 'Interviewer manner', text: config.interviewerInstructions }] : []),
    ],
    thankYou: each((language) => thankYouTextFor(config, language)?.trim() || V5_THANK_YOU[language](config.name)),
    ...(contact ? { researcherContact: contact } : {}),
    voice,
    unfinished: 'discard',
    models: Object.fromEntries(JOBS.map((job) => [job, { ...options.model }])) as Protocol['models'],
    conversationReasoning: conversationEffort(config),
    reading: { focus: DEFAULT_READING_FOCUS, codebook: [], language: options.readingLanguage },
    ...(config.parentStudyId ? { parentStudyId: config.parentStudyId } : {}),
  };
}
