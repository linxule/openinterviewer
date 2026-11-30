import type { StudyConfig } from '@/types';
import { consentTextFor, studyLanguages, thankYouTextFor, type InterviewLanguage } from '@/lib/i18n/languages';
import { conversationEffort } from '@/lib/providers/effort';
import { DEFAULT_READING_FOCUS } from './startingTexts';
import { JOBS, type GuideItem, type LocalizedText, type ModelChoice, type Protocol } from './types';
import {
  V5_BEHAVIOR_MODES,
  V5_CLOSING_QUESTIONS,
  V5_CONSENT,
  V5_CORE_QUESTIONS,
  V5_INTERVIEW_FLOW,
  V5_MANNER_TITLE,
  V5_QUESTION_CRAFT,
  V5_THANK_YOU,
  v5Opening,
} from './v5Words';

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
    { id: freeId('opening'), kind: 'opening', text: v5Opening(config.coreQuestions.length, firstRequired?.label), probes: [] },
    ...config.profileSchema.map(({ id, ...field }): GuideItem => ({ id, kind: 'profile', field })),
    ...config.coreQuestions.map((text, index): GuideItem => ({ id: freeId(`question-${index + 1}`), kind: 'question', text, probes: [] })),
    ...V5_CLOSING_QUESTIONS.map((text, index): GuideItem => ({ id: freeId(`closing-${index + 1}`), kind: 'closing', text, probes: [] })),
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
      V5_QUESTION_CRAFT,
      V5_BEHAVIOR_MODES[config.aiBehavior],
      V5_INTERVIEW_FLOW,
      ...(config.interviewerInstructions ? [{ title: V5_MANNER_TITLE, text: config.interviewerInstructions }] : []),
    ].map((block) => ({ ...block })),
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
