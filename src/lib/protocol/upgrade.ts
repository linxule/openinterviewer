import { VOICE_INPUT_MODES, type AIBehavior, type AIProviderType, type StudyConfig, type VoiceInputMode } from '@/types';
import { consentTextFor, isInterviewLanguage, studyLanguages, thankYouTextFor, type InterviewLanguage } from '@/lib/i18n/languages';
import { conversationEffort } from '@/lib/providers/effort';
import { DEFAULT_READING_FOCUS, QUESTION_WORDING } from './startingTexts';
import { JOBS, type GuideItem, type LocalizedText, type ModelChoice, type Protocol } from './types';
import { V5_CONSENT, V5_MODEL_NAMES, V5_PROVIDER_NAMES, V5_THANK_YOU } from './v5Words';
import { isRecord } from './validate';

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
  const count = questionCount > 0 ? ` and say there will be about ${questionCount} main question${questionCount === 1 ? '' : 's'}` : '';
  return `In one or two brief sentences, thank them for taking part${count}. Then ask one plain, open question about their ${firstRequiredLabel?.toLowerCase() || 'background'} and context, without praising or evaluating, so that it does not feel like a form.`;
}

const CLOSING_QUESTIONS = [
  'Is there anything else about what we have talked about that you\'d like to explore or share?',
  'As a final question - do you have any feedback for the researchers about this study or interview experience?',
];

/**
 * How a 5.4.x installation sent responses to the provider, as its consent
 * page disclosed it: on Cloudflare `cloudflare-gateway` or `direct`, on Node
 * `direct` or Vercel's `gateway`.
 */
export type V5Transport = 'direct' | 'gateway' | 'cloudflare-gateway';

/** The part of a 5.x configuration the upgrade reads, every field present. */
type V5Study = Pick<StudyConfig,
  | 'name' | 'description' | 'researchQuestion' | 'coreQuestions' | 'topicAreas' | 'profileSchema' | 'aiBehavior'
  | 'interviewLanguages' | 'consentText' | 'consentTextTranslations' | 'thankYouText' | 'thankYouTextTranslations'
  | 'researcherContact' | 'interviewerInstructions' | 'enableReasoning' | 'parentStudyId'
> & { voiceInput: VoiceInputMode; aiProviderCommitment?: 'fixed' | 'may-change'; model: ModelChoice | null };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []);
const present = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value : undefined);
const translations = (value: unknown): Partial<Record<InterviewLanguage, string>> =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([language, words]) => isInterviewLanguage(language) && typeof words === 'string')) : {};

/**
 * The model a stored 5.x study named: a 5.x provider and a model id. A study
 * without one runs on the installation's default, discloses no provider and
 * is converted paused.
 */
export function storedModelOf(stored: object): ModelChoice | null {
  const { aiProvider, aiModel } = stored as Record<string, unknown>;
  return typeof aiProvider === 'string' && Object.hasOwn(V5_PROVIDER_NAMES, aiProvider) && present(aiModel)
    ? { provider: aiProvider as AIProviderType, model: aiModel as string }
    : null;
}

/** A stored 5.x record of any shape, read as the upgrade's input: a missing list is empty and a missing text absent. */
function projectV5(stored: object): V5Study {
  const c = stored as Record<string, unknown>;
  return {
    name: text(c.name),
    description: text(c.description),
    researchQuestion: text(c.researchQuestion),
    coreQuestions: texts(c.coreQuestions),
    topicAreas: texts(c.topicAreas),
    profileSchema: (Array.isArray(c.profileSchema) ? c.profileSchema : [])
      .filter((field): field is Record<string, unknown> => isRecord(field) && typeof field.id === 'string' && field.id !== '')
      .map((field) => ({
        id: field.id as string,
        label: text(field.label),
        extractionHint: text(field.extractionHint),
        required: field.required === true,
        ...(Array.isArray(field.options) ? { options: texts(field.options) } : {}),
      })),
    aiBehavior: c.aiBehavior === 'structured' || c.aiBehavior === 'exploratory' ? c.aiBehavior : 'standard',
    interviewLanguages: [...new Set(texts(c.interviewLanguages).filter(isInterviewLanguage))],
    consentText: text(c.consentText),
    consentTextTranslations: translations(c.consentTextTranslations),
    thankYouText: typeof c.thankYouText === 'string' ? c.thankYouText : undefined,
    thankYouTextTranslations: translations(c.thankYouTextTranslations),
    researcherContact: present(c.researcherContact),
    interviewerInstructions: present(c.interviewerInstructions),
    enableReasoning: c.enableReasoning === true,
    parentStudyId: present(c.parentStudyId),
    aiProviderCommitment: c.aiProviderCommitment === 'fixed' || c.aiProviderCommitment === 'may-change' ? c.aiProviderCommitment : undefined,
    voiceInput: (VOICE_INPUT_MODES as readonly unknown[]).includes(c.voiceInput) ? c.voiceInput as VoiceInputMode : 'off',
    model: storedModelOf(stored),
  };
}

/** How the released page said where responses go, and what the study promised about its model. */
function disclosureAndCommitment(
  { provider, model }: ModelChoice,
  transport: V5Transport,
  promise: 'fixed' | 'may-change' | undefined,
): ((language: InterviewLanguage) => string)[] {
  const providerName = V5_PROVIDER_NAMES[provider];
  const modelName = V5_MODEL_NAMES[provider][model] ?? model;
  const openRouter = provider === 'openrouter';
  const disclosure = (language: InterviewLanguage) => {
    const words = V5_CONSENT[language].transport;
    switch (transport) {
      case 'cloudflare-gateway': return openRouter ? words.cloudflareGatewayOpenRouter : words.cloudflareGateway(providerName);
      case 'gateway': return words.vercelGateway(providerName);
      case 'direct': return openRouter ? words.directOpenRouter : words.direct(providerName);
    }
  };
  const commitment = (language: InterviewLanguage) => {
    const words = V5_CONSENT[language].commitment;
    if (promise === 'may-change') return words.mayChange;
    return openRouter ? words.fixedOpenRouter(modelName) : words.fixed(modelName, providerName);
  };
  return promise ? [disclosure, commitment] : [disclosure];
}

/**
 * A 5.x study as blocks: every sentence the released 5.4.8 consent page
 * showed for its settings, in every language it offered, and the
 * instructions its interviewer was sent, stored as the study's own text. The
 * time estimate 5.4 showed is not carried: it was untrue. A gap in a custom
 * consent block takes its first nonblank text in the study's language order.
 * Every job runs on the model the study stored, or on `defaultModel` when it
 * stored none; such a study's page disclosed no provider and made no
 * commitment, so neither is written. A stored record of any shape converts
 * without throwing.
 */
export function upgradeProtocol(
  stored: object,
  options: { defaultModel: ModelChoice; transport: V5Transport; readingLanguage: InterviewLanguage },
): Protocol {
  const study = projectV5(stored);
  const [first, ...rest] = studyLanguages(study);
  const languages: Protocol['languages'] = [first, ...rest];
  const voice = study.voiceInput;
  const contact = study.researcherContact;
  const each = (words: (language: InterviewLanguage) => string): LocalizedText =>
    Object.fromEntries(languages.map((language) => [language, words(language)]));

  // The released page's data notice, sentence by sentence; its label opens the first.
  type Words = (language: InterviewLanguage) => string;
  const notice: Words[] = [
    ...(study.model ? disclosureAndCommitment(study.model, options.transport, study.aiProviderCommitment) : []),
    ...(voice === 'off' ? [] : [(language: InterviewLanguage) => V5_CONSENT[language].voice[voice]]),
    (language) => V5_CONSENT[language].controller,
    ...(contact ? [(language: InterviewLanguage) => `${V5_CONSENT[language].researcherContact} ${contact}`] : []),
  ];

  const researcherText = each((language) => consentTextFor(study, language));
  const fallback = Object.values(researcherText).find((words) => words.trim() !== '');
  const blocks: LocalizedText[] = [
    ...(fallback === undefined ? [] : [each((language) => present(researcherText[language]) ?? fallback)]),
    each((language) => {
      const m = V5_CONSENT[language];
      return [
        m.structureTitle,
        `1. ${m.background}\n${m.backgroundHint}`,
        `2. ${m.coreQuestions(study.coreQuestions.length)}\n${m.coreHint}`,
        `3. ${m.followUps}\n${m.followUpsHint}`,
        `4. ${m.feedback}\n${m.feedbackHint}`,
      ].join('\n\n');
    }),
    ...notice.map((words, index) => each((language) => (index === 0 ? `${V5_CONSENT[language].dataNoticeLabel} ${words(language)}` : words(language)))),
  ];

  // Profile items keep their 5.x field ids; the other items take ids no profile field already has.
  const taken = new Set(study.profileSchema.map((field) => field.id));
  const freeId = (wanted: string) => {
    let id = wanted;
    while (taken.has(id)) id = `${id}-x`;
    taken.add(id);
    return id;
  };
  const firstRequired = study.profileSchema.find((field) => field.required);
  const guide: GuideItem[] = [
    { id: freeId('opening'), kind: 'opening', text: opening(study.coreQuestions.length, firstRequired?.label), probes: [] },
    ...study.profileSchema.map(({ id, ...field }): GuideItem => ({ id, kind: 'profile', field })),
    ...study.coreQuestions.map((question, index): GuideItem => ({ id: freeId(`question-${index + 1}`), kind: 'question', text: question, probes: [] })),
    ...CLOSING_QUESTIONS.map((question, index): GuideItem => ({ id: freeId(`closing-${index + 1}`), kind: 'closing', text: question, probes: [] })),
  ];

  return {
    name: study.name,
    description: study.description,
    researchQuestion: study.researchQuestion,
    topicAreas: study.topicAreas,
    languages,
    consent: {
      label: each((language) => V5_CONSENT[language].label),
      blocks: blocks.map((words) => ({ text: words })),
      acceptLabel: each((language) => V5_CONSENT[language].accept),
    },
    guide,
    instructions: [
      { title: 'How to ask', text: QUESTION_WORDING },
      { title: 'How far to follow up', text: FOLLOW_UP[study.aiBehavior] },
      { title: 'Order of the interview', text: ORDER },
      ...(study.interviewerInstructions ? [{ title: 'Interviewer manner', text: study.interviewerInstructions }] : []),
    ],
    thankYou: each((language) => thankYouTextFor(study, language)?.trim() || V5_THANK_YOU[language](study.name)),
    ...(contact ? { researcherContact: contact } : {}),
    voice,
    unfinished: 'discard',
    models: Object.fromEntries(JOBS.map((job) => [job, { ...(study.model ?? options.defaultModel) }])) as Protocol['models'],
    conversationReasoning: conversationEffort(study),
    reading: { focus: DEFAULT_READING_FOCUS, codebook: [], language: options.readingLanguage },
    ...(study.parentStudyId ? { parentStudyId: study.parentStudyId } : {}),
  };
}
