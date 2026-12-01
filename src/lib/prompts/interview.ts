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
