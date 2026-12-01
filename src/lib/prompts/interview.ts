// The 6.0 interviewer prompt builder.
//
// The interviewer is told the researcher's instructions, word for word and in
// their order, then the study and its guide as data. The code adds only the
// language line, the reply format and the state of the conversation.

import {
  LANGUAGE_ENGLISH_NAMES,
  LANGUAGE_NATIVE_NAMES,
  type InterviewLanguage,
} from '@/lib/i18n/languages';
import type { ProfileUpdate, Turn } from '@/lib/conversation/types';
import type { GuideItem, Protocol } from '@/lib/protocol/types';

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
  minutesSinceConsent?: number;
  /** The conversation's length limit in characters; MODEL_INPUT_CHARS unless a smaller one is given (the evaluation's). */
  inputLimit?: number;
  /** Maximum participant answers, when the caller has a turn budget. */
  turnBudget?: number;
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
  participantAnswerCount: number;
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
  return { covered, profile, revisit, participantAnswerCount: answers.size };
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
export const ALL_ASKED = 'Every guide item, including closing, has been asked: write a brief, natural farewell and set next to "end", unless the participant just asked a direct question or opened an unfinished thought in reply to your closing question.';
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

/** The conversation as every provider receives it: each turn numbered by its seq, its text unchanged. */
export function renderTurns(turns: readonly PromptTurn[]): string {
  return turns
    .map((turn) => `[${turn.seq}] ${turn.role === 'interviewer' ? 'INTERVIEWER' : 'PARTICIPANT'}: ${turn.text}`)
    .join('\n\n');
}

/** The transcript stays verbatim; the last thing the interviewer reads is what is left to ask. */
function buildInterviewerTurnInput({ protocol, turns, minutesSinceConsent, inputLimit = MODEL_INPUT_CHARS, turnBudget }: InterviewerInput): string {
  const conversation = renderTurns(turns);
  const state = foldGuideState(protocol.guide, turns);
  const covered: string[] = [];
  const main: string[] = [];
  const closing: string[] = [];
  const pendingProfile: string[] = [];
  const lastReplySeq = turns.findLast((turn) => turn.role === 'interviewer')?.seq;
  let mainJustCovered = false;
  let closingAskedCount = 0;
  for (const item of protocol.guide) {
    const recordedAt = state.covered.get(item.id);
    if (recordedAt !== undefined) covered.push(item.id);
    if (item.kind === 'profile') {
      const status = state.profile.get(item.id)?.status;
      if (item.field.required && (status === undefined || status === 'vague')) pendingProfile.push(item.id);
    } else if (recordedAt === undefined) {
      const unasked = item.kind === 'closing' ? closing : main;
      unasked.push(item.id);
    } else if (item.kind === 'closing') {
      closingAskedCount += 1;
    } else if (recordedAt === lastReplySeq) {
      mainJustCovered = true;
    }
  }

  const remainingTurns = turnBudget === undefined ? Infinity : turnBudget - state.participantAnswerCount;
  const charNearLimit = conversation.length >= inputLimit * CLOSE_AT_SHARE;
  const budgetWindow = remainingTurns <= Math.max(1, closing.length + 1);
  const oneQuestionLeft = charNearLimit || remainingTurns <= 2;
  const elapsed = minutesSinceConsent === undefined ? 'not available' : `${Math.max(0, Math.floor(minutesSinceConsent))} min since consent`;
  const list = (items: readonly (string | number)[]) => items.join(', ') || 'none';
  const now = [
    'NOW',
    `Already asked or covered: ${list(covered)}`,
    `Main questions not yet asked: ${list(main)}`,
    `Closing questions not yet asked: ${list(closing)}`,
    `Required profile items still pending: ${list(pendingProfile)}`,
    `You meant to come back to: ${list(state.revisit)}`,
    `Elapsed: ${elapsed}. Participant answers so far: ${state.participantAnswerCount}.`,
  ];
  if (main.length === 0) {
    now.push(closing.length === 0 ? ALL_ASKED : 'All main guide questions are covered.');
  }
  if (oneQuestionLeft) {
    now.push(CLOSE_STATE);
  } else if (budgetWindow) {
    now.push('Your remaining turn budget leaves room only for the remaining closing questions and your farewell.');
  }
  if (oneQuestionLeft && (closing.length === 0 || remainingTurns < 2 || (charNearLimit && closingAskedCount > 0))) {
    now.push('Write a brief, natural farewell now and set next to "end". Do not ask another question.');
  } else if (closing.length > 0 && (budgetWindow || charNearLimit || main.length === 0)) {
    now.push(mainJustCovered && !budgetWindow && !charNearLimit
      ? 'Take at most one essential follow-up on the latest answer, if needed, then go directly to the next closing question.'
      : `Ask the next closing question now (${closing[0]}) and set next to "continue" so the participant can answer it.`);
  }
  return `THE CONVERSATION SO FAR\n${conversation || OPENING_STATE}\n\n${now.join('\n')}`;
}

export function buildInterviewerPrompt(input: InterviewerInput): InterviewerPrompt {
  const { protocol, language } = input;
  const instructions = protocol.instructions.map(({ title, text }) => (title ? `${title}\n${text}` : text));
  const system = [
    ...instructions,
    studyBlock(protocol),
    ['THE GUIDE', 'In the researcher\'s order. Each item starts with the id used in NOW. Closing items are your last questions, each one the participant answers; the end comes after them unless the participant wants to stop sooner.', ...protocol.guide.map(guideLine)].join('\n'),
    languageLine(language),
    INTERVIEWER_REPLY_FORMAT,
  ].join('\n\n');
  return { system, input: buildInterviewerTurnInput(input) };
}
