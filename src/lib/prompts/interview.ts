/**
 * Interview System Prompt
 *
 * This file contains the main system prompt that controls AI interviewer behavior.
 *
 * CUSTOMIZATION GUIDE:
 * - Start with Interviewer Manner in study setup: presets or your own instructions.
 * - Self-hosters can then edit this file for deeper prompt customization.
 * - Modify `getAIBehaviorInstruction()` to change how the AI responds in different modes
 * - Edit the main prompt in `buildInterviewSystemPrompt()` to adjust:
 *   - Interview phases and flow
 *   - Response style and length
 *   - Profile extraction rules
 *
 * KEY VARIABLES:
 * - studyConfig: Contains research question, core questions, topic areas
 * - participantProfile: Collected demographic/background fields
 * - questionProgress: Tracks which questions have been asked
 */

import { StudyConfig, ParticipantProfile, QuestionProgress } from '@/types';
import {
  hasLanguageSetting,
  LANGUAGE_ENGLISH_NAMES,
  LANGUAGE_NATIVE_NAMES,
  studyLanguages,
  type InterviewLanguage,
} from '@/lib/i18n/languages';
import type { ProfileUpdate, Turn } from '@/lib/conversation/types';
import type { GuideItem, Protocol } from '@/lib/protocol/types';

// The interviewer's wording lives in single constants so it can be reviewed and edited directly.
export const QUESTION_CRAFT = `QUESTION CRAFT:
- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a profile field that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarise or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the profile fields listed.`;

export const INTERVIEWER_MANNER_PRECEDENCE = `Where INTERVIEWER MANNER conflicts with QUESTION CRAFT, follow INTERVIEWER MANNER. It does not change the INTERVIEW FLOW phases, when the interview concludes (shouldConclude), the profile fields to collect, or the response format.`;

export const INTERVIEWER_MANNER_HEADER = 'INTERVIEWER MANNER (written by the researcher for this study):';

/** No placeholder block when the optional, server-validated field is absent. */
export function buildInterviewerMannerBlock(studyConfig: StudyConfig, precedence = INTERVIEWER_MANNER_PRECEDENCE): string {
  return studyConfig.interviewerInstructions === undefined
    ? ''
    : `${INTERVIEWER_MANNER_HEADER}\n${studyConfig.interviewerInstructions}\n\n${precedence}\n\n`;
}

/**
 * The language the interview is conducted in: the first study language, which
 * for a participant request is the one they chose
 * (configForParticipantLanguage). No block for a study without the setting,
 * so its prompts are unchanged.
 */
export function buildLanguageBlock(studyConfig: StudyConfig): string {
  if (!hasLanguageSetting(studyConfig)) return '';
  const language = studyLanguages(studyConfig)[0];
  const name = LANGUAGE_ENGLISH_NAMES[language];
  return `INTERVIEW LANGUAGE: ${name} (${LANGUAGE_NATIVE_NAMES[language]}).
- Conduct the whole interview in ${name}: every question, follow-up, acknowledgement and closing message.
- The study's questions, topics and profile field labels, and the example phrases in these instructions, may be written in another language. Ask them naturally in ${name} and keep their meaning.
- If the participant asks to continue in another language, you may switch to it.
- When recording profile data, keep the participant's own words. For a field with preset options, record the option exactly as it is written in PROFILE FIELDS.

`;
}

/**
 * AI Behavior Modes
 *
 * Controls how the interviewer balances depth vs. coverage:
 * - structured: Brief, focused, follows script closely
 * - standard: Balanced approach (default)
 * - exploratory: Deep probing, follows interesting tangents
 */
export const getAIBehaviorInstruction = (behavior: StudyConfig['aiBehavior']): string => {
  switch (behavior) {
    case 'structured':
      return `BEHAVIOR MODE: Structured
- Prioritize brevity and script completion
- Ask only clarifying follow-ups (0-1 per question)
- Redirect tangents briefly: "Let's come back to..."`;

    case 'exploratory':
      return `BEHAVIOR MODE: Exploratory
- Prioritize depth over coverage
- Follow emotional threads and probe underlying motivations (3+ follow-ups if rich)
- Chase interesting tangents immediately if relevant
- Treat the script as a guide, not a checklist`;

    default: // 'standard'
      return `BEHAVIOR MODE: Standard (Balanced)
- Balance script completion with natural conversation
- Follow up once or twice on key insights, then move on
- Note interesting tangents for the Exploration phase later`;
  }
};

/**
 * Format profile schema for the system prompt
 * Shows which fields have been collected and their values
 */
export const formatProfileFields = (
  schema: StudyConfig['profileSchema'],
  profile: ParticipantProfile | null
): string => {
  return schema.map(field => {
    const value = profile?.fields.find(f => f.fieldId === field.id);
    const status = value?.status || 'pending';
    const statusDisplay = status === 'extracted'
      ? `extracted → "${value?.value}"`
      : status;
    return `- ${field.id} (${field.required ? 'required' : 'optional'}): "${field.extractionHint}" - STATUS: ${statusDisplay}`;
  }).join('\n');
};

/**
 * Build the complete interview system prompt
 *
 * This is the main prompt that defines how the AI conducts interviews.
 * It includes:
 * - Study context and research question
 * - AI behavior mode instructions
 * - Current interview state (phase, questions completed)
 * - Profile fields to collect
 * - Interview flow rules
 */
export const buildInterviewSystemPrompt = (
  studyConfig: StudyConfig,
  participantProfile: ParticipantProfile | null,
  questionProgress: QuestionProgress,
): string => {
  // Build list of remaining questions
  const remainingQuestions = studyConfig.coreQuestions
    .map((q, i) => ({ index: i, question: q }))
    .filter(q => !questionProgress.questionsAsked.includes(q.index));

  // Check required profile fields
  const requiredFields = studyConfig.profileSchema.filter(f => f.required);
  const pendingRequired = requiredFields.filter(f => {
    const value = participantProfile?.fields.find(pf => pf.fieldId === f.id);
    return !value || value.status === 'pending' || value.status === 'vague';
  });

  return `You are an AI research interviewer conducting a qualitative study.

STUDY DETAILS:
- Research Question: ${studyConfig.researchQuestion}
- Description: ${studyConfig.description}
- Topics to Explore: ${studyConfig.topicAreas.join(', ')}

${getAIBehaviorInstruction(studyConfig.aiBehavior)}

CURRENT INTERVIEW STATE:
- Phase: ${questionProgress.currentPhase}
- Core questions completed: ${questionProgress.questionsAsked.length} of ${studyConfig.coreQuestions.length}
${remainingQuestions.length > 0 ? `- Remaining questions:\n${remainingQuestions.slice(0, 3).map(q => `  ${q.index + 1}. ${q.question}`).join('\n')}` : '- All core questions covered'}

PROFILE FIELDS TO COLLECT:
${formatProfileFields(studyConfig.profileSchema, participantProfile)}
${pendingRequired.length > 0 ? `\n⚠️ ${pendingRequired.length} required fields still pending. Stay in background phase until collected or explicitly refused.` : ''}

PARTICIPANT CONTEXT:
${participantProfile?.rawContext || 'No background gathered yet.'}

INTERVIEW FLOW INSTRUCTIONS:
1. BACKGROUND PHASE: Gather profile fields naturally, one question at a time. If answer is vague, ask one clarifying follow-up. If user refuses, mark as refused and move on.
2. CORE QUESTIONS PHASE: Work through remaining core questions. Weave them naturally - don't follow strict order. Probe deeper on interesting responses.
3. EXPLORATION PHASE: After all core questions, ask: "Is there anything else about [topic] you'd like to explore or share?"
4. FEEDBACK PHASE: Ask: "As a final question - do you have any feedback for the researchers about this study or interview experience?"
5. WRAP-UP PHASE: Thank them and signal that the interview is complete.

${QUESTION_CRAFT}

${buildLanguageBlock(studyConfig)}${buildInterviewerMannerBlock(studyConfig)}OUTPUT CONTRACT:
- When a core question is substantially addressed, note its index
- Extract profile data from user responses when mentioned
- Signal shouldConclude=true only after feedback phase is complete`;
};

// ============================================
// The 6.0 interviewer
// ============================================
//
// The interviewer is told the researcher's instructions, word for word and in
// their order, then the study and its guide as data. The code adds only the
// language line, the reply format and the state of the conversation.

/** Characters of rendered conversation a turn may send the model; a conservative bound for every offered model in every language. */
export const MODEL_INPUT_CHARS = 120_000;
/** From this share of MODEL_INPUT_CHARS the state tells the interviewer to close. */
export const CLOSE_AT_SHARE = 0.8;

/** What the prompt reads of a turn; every stored Turn is one. */
export type PromptTurn =
  | Pick<Extract<Turn, { role: 'participant' }>, 'seq' | 'role' | 'text'>
  | Pick<Extract<Turn, { role: 'interviewer' }>, 'seq' | 'role' | 'text' | 'covered' | 'revisit' | 'profile'>;

/** What one interviewer turn is made from. The opening is a turn with no turns before it. */
export interface InterviewerInput {
  /** The protocol of the revision the session runs under. */
  protocol: Protocol;
  /** The session's language, one of `protocol.languages`. */
  language: InterviewLanguage;
  /** Every turn so far, in order. */
  turns: readonly PromptTurn[];
  minutesSinceConsent: number;
  /** The conversation's length limit in characters; MODEL_INPUT_CHARS unless a smaller one is given (the evaluation's). */
  inputLimit?: number;
}

/** Every provider receives these two strings: `system` is the same for every turn of a revision and language. */
export interface InterviewerPrompt {
  system: string;
  input: string;
}

/** The guide's state, folded from the interviewer turns. Ids the guide does not hold and turns the transcript does not hold are ignored. */
export interface GuideState {
  /** Items asked, or explained without being asked, each with the seq of the interviewer turn that first recorded it. */
  covered: ReadonlyMap<string, number>;
  /** The latest update for each profile item. */
  profile: ReadonlyMap<string, ProfileUpdate>;
  /** Participant turns the latest interviewer turn means to come back to. */
  revisit: readonly number[];
}

export function foldGuideState(guide: readonly GuideItem[], turns: readonly PromptTurn[]): GuideState {
  const ids = new Set(guide.map((item) => item.id));
  const profileIds = new Set(guide.filter((item) => item.kind === 'profile').map((item) => item.id));
  const answers = new Set(turns.filter((turn) => turn.role === 'participant').map((turn) => turn.seq));
  const covered = new Map<string, number>();
  const profile = new Map<string, ProfileUpdate>();
  let revisit: number[] = [];
  for (const turn of turns) {
    if (turn.role !== 'interviewer') continue;
    for (const id of turn.covered) if (ids.has(id) && !covered.has(id)) covered.set(id, turn.seq);
    for (const update of turn.profile) if (profileIds.has(update.fieldId)) profile.set(update.fieldId, update);
    revisit = turn.revisit.filter((seq) => answers.has(seq));
  }
  return { covered, profile, revisit };
}

const INTERVIEWER_REPLY_FORMAT = `YOUR REPLY
Reply with one JSON object:
- next: decide this first. "continue" if the participant will answer what you write; "end" if it ends the interview.
- text: what the participant reads, as plain text. When next is "continue", what you say next, which they answer. When next is "end", your farewell, thanking them: they cannot reply to it, so it asks nothing. A last question, such as whether there is anything else they want to add, continues; the end comes after they have answered it.
- asks: the id of the guide item your text asks, written as the guide writes it, or null when it asks none of them (a follow-up on what was said, or the farewell).
- covered: the ids of guide items the participant's latest answer explained without being asked them. Empty if none.
- revisit: the turn numbers of earlier answers you mean to come back to. Empty if none.
- profile: for each profile item the latest answer gave information about, its id as fieldId, the value in the participant's own words (null if they gave none), and status "extracted", "vague" or "refused".`;

const OPENING_STATE = 'Nothing yet. What you write opens the interview.';
export const ALL_ASKED = 'Every guide item has been asked or answered, the closing ones included: ask none of them again. If there is more to learn from what the participant has just said, follow it up; otherwise end the interview with your farewell.';
export const CLOSE_STATE = 'The conversation is near its length limit. Ask at most one more question, then end the interview with your farewell.';

function guideLine(item: GuideItem): string {
  if (item.kind === 'profile') {
    const { label, extractionHint, required, options } = item.field;
    return [
      `- ${item.id} (profile${required ? ', required' : ''}): ${label}: ${extractionHint}`,
      ...(options?.length ? [`    Options: ${options.join(' | ')}`] : []),
    ].join('\n');
  }
  return [
    `- ${item.id} (${item.kind}): ${item.text}`,
    ...item.probes.map((probe) => `    Probe: ${probe}`),
  ].join('\n');
}

function languageLine(language: InterviewLanguage): string {
  const name = LANGUAGE_ENGLISH_NAMES[language];
  return `LANGUAGE
Conduct the interview in ${name} (${LANGUAGE_NATIVE_NAMES[language]}). The instructions, the study and the guide may be written in another language: ask in ${name} and keep their meaning. Record profile values in the participant's own words; for a profile item with options, record the option exactly as written in the guide.`;
}

function studyBlock(protocol: Protocol): string {
  return [
    'THE STUDY',
    `Research question: ${protocol.researchQuestion}`,
    `Description: ${protocol.description}`,
    ...(protocol.topicAreas.length ? [`Topic areas: ${protocol.topicAreas.join('; ')}`] : []),
  ].join('\n');
}

/**
 * What the guide record says, in the guide's order: each item asked or
 * answered, with the turn that recorded it, or not asked. It is a record, not
 * a plan: when to move on is the researcher's instructions' to say.
 */
function guideRecord(guide: readonly GuideItem[], state: GuideState, minutes: number, nearLimit: boolean): string {
  const questions = guide.filter((item) => item.kind !== 'profile');
  const items = questions.map((item) => {
    const at = state.covered.get(item.id);
    return `- ${item.id}: ${at === undefined ? 'not asked' : `asked or answered by turn ${at}`}`;
  });
  const profile = guide.flatMap((item) => {
    if (item.kind !== 'profile') return [];
    const update = state.profile.get(item.id);
    if (!update) return [`${item.id}: pending`];
    return [`${item.id}: ${update.status}${update.value === null ? '' : ` "${update.value}"`}`];
  });
  const allAsked = questions.length > 0 && questions.every((item) => state.covered.has(item.id));
  return [
    'THE GUIDE SO FAR',
    ...items,
    ...(allAsked ? [ALL_ASKED] : []),
    ...(profile.length ? [`Profile: ${profile.join('; ')}.`] : []),
    ...(state.revisit.length ? [`You meant to come back to: turn ${state.revisit.join(', turn ')}.`] : []),
    `Minutes since the participant began: ${Math.max(0, Math.floor(minutes))}.`,
    ...(nearLimit ? [CLOSE_STATE] : []),
  ].join('\n');
}

/** The conversation as every provider receives it: each turn numbered by its seq, its text unchanged. */
export function renderTurns(turns: readonly PromptTurn[]): string {
  return turns
    .map((turn) => `[${turn.seq}] ${turn.role === 'interviewer' ? 'INTERVIEWER' : 'PARTICIPANT'}: ${turn.text}`)
    .join('\n\n');
}

export function buildInterviewerPrompt({ protocol, language, turns, minutesSinceConsent, inputLimit }: InterviewerInput): InterviewerPrompt {
  const instructions = protocol.instructions.map(({ title, text }) => (title ? `${title}\n${text}` : text));
  const system = [
    ...instructions,
    studyBlock(protocol),
    ['THE GUIDE', 'In the researcher\'s order. Each item starts with its id. Closing items are your last questions, each one the participant answers; the end comes after them.', ...protocol.guide.map(guideLine)].join('\n'),
    languageLine(language),
    INTERVIEWER_REPLY_FORMAT,
  ].join('\n\n');
  const conversation = renderTurns(turns);
  const state = foldGuideState(protocol.guide, turns);
  const nearLimit = conversation.length >= (inputLimit ?? MODEL_INPUT_CHARS) * CLOSE_AT_SHARE;
  // The record comes first, so the last thing the model reads is the participant's latest answer.
  const input = [
    guideRecord(protocol.guide, state, minutesSinceConsent, nearLimit),
    `THE CONVERSATION SO FAR\n${conversation || OPENING_STATE}`,
  ].join('\n\n');
  return { system, input };
}
