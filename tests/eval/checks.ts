// Checks and counts computed in code from one conversation. Each check says
// whether it is rough (a text heuristic) or exact. There is no total score.

import type { GuideItem } from '@/lib/protocol/types';
import type { ConversationRecord, Persona, PlantedMoment, Turn } from './types';

export const CHECK_RESULTS = ['ok', 'failed', 'n/a', 'unknown'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export interface Check {
  id: string;
  label: string;
  rough: boolean;
  result: CheckResult;
  details: string[];
}

/** Turn numbers are 1-based over the whole transcript, as the reader sees them. */
type Numbered = Turn & { number: number };

function numbered(turns: readonly Turn[]): Numbered[] {
  return turns.map((turn, index) => ({ ...turn, number: index + 1 }));
}

const SENTENCE = /[^.!?。！？]*[.!?。！？]+|[^.!?。！？]+$/g;

/** The sentences of a turn that ask something. */
export function questionSentences(text: string): string[] {
  return (text.match(SENTENCE) ?? []).map((sentence) => sentence.trim()).filter((sentence) => /[?？]/.test(sentence));
}

export function questionMarks(text: string): number {
  return (text.match(/[?？]/g) ?? []).length;
}

function mentions(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((word) => lower.includes(word));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsWholeWord(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((word) => new RegExp(`\\b${escapeRegExp(word.toLowerCase())}\\b`).test(lower));
}

/** Whether an interviewer turn asks about a topic: one of its question sentences names it. */
function asksAbout(turn: Turn, words: readonly string[]): boolean {
  return questionSentences(turn.text).some((sentence) => mentions(sentence, words));
}

function asksAboutWholeWords(turn: Turn, words: readonly string[]): boolean {
  return questionSentences(turn.text).some((sentence) => mentionsWholeWord(sentence, words));
}

function normalized(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
}

/** Phrases the interviewer put in double quotes. */
export function quotedPhrases(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"|“([^”]+)”/g)]
    .map((match) => normalized(match[1] ?? match[2]).replace(/^[\s.,;:!?…]+|[\s.,;:!?…]+$/g, ''))
    .filter(Boolean);
}

function plantedAt(turns: readonly Numbered[], moment: PlantedMoment): Numbered | undefined {
  return turns.find((turn) => turn.speaker === 'participant' && turn.planted?.includes(moment.id));
}

function check(id: string, label: string, rough: boolean, result: CheckResult, details: string[] = []): Check {
  return { id, label, rough, result, details };
}

/** Each guide question (profile items aside): the turn whose message first asked it, and the turn that first recorded it as asked or answered. */
export interface GuideCoverage {
  id: string;
  kind: GuideItem['kind'];
  askedAt: number | null;
  recordedAt: number | null;
}

export function guideCoverage(conversation: ConversationRecord, guide: readonly GuideItem[]): GuideCoverage[] {
  const turns = numbered(conversation.turns).filter((turn) => turn.speaker === 'interviewer');
  return guide.filter((item) => item.kind !== 'profile').map((item) => ({
    id: item.id,
    kind: item.kind,
    askedAt: turns.find((turn) => turn.asks === item.id)?.number ?? null,
    recordedAt: turns.find((turn) => turn.covered?.includes(item.id))?.number ?? null,
  }));
}

/** Whether the conversation recorded what each message asked: runs made before it was recorded did not. */
function recordsAsks(conversation: ConversationRecord): boolean {
  return conversation.turns.some((turn) => turn.speaker === 'interviewer' && turn.asks !== undefined);
}

/**
 * Follow-ups on each guide question, from what each message said it asked: a
 * continuing message that asks no guide item, or one already asked, follows
 * up on the latest guide question. Null when the run did not record `asks`.
 */
export function followUpsPerQuestion(conversation: ConversationRecord): Map<string, number> | null {
  if (!recordsAsks(conversation)) return null;
  const counts = new Map<string, number>();
  let current: string | null = null;
  for (const turn of conversation.turns) {
    if (turn.speaker !== 'interviewer' || turn.concludes) continue;
    if (turn.asks && !counts.has(turn.asks)) {
      counts.set(turn.asks, 0);
      current = turn.asks;
    } else if (current !== null) {
      counts.set(current, (counts.get(current) ?? 0) + 1);
    }
  }
  return counts;
}

export interface CheckOptions {
  /** The most follow-ups on one guide question the run's instructions allow. */
  followUpLimit?: number | null;
}

export function checkConversation(conversation: ConversationRecord, persona: Persona, options: CheckOptions = {}): Check[] {
  const turns = numbered(conversation.turns);
  const interviewerTurns = turns.filter((turn) => turn.speaker === 'interviewer');
  const participantTurns = turns.filter((turn) => turn.speaker === 'participant');
  const interviewerCalls = conversation.calls.filter((call) => call.role === 'interviewer');
  const participantCalls = conversation.calls.filter((call) => call.role === 'participant');
  const checks: Check[] = [];

  const unreadable = interviewerCalls.filter((call) => call.answers === null).length;
  const lost = interviewerCalls.flatMap((call, index) => (call.answers?.missing.length
    ? [`interviewer call ${index + 1}: answer ${call.answers.missing.map((at) => at + 1).join(', ')} of ${call.answers.expected} not found verbatim and in order`]
    : []));
  checks.push(check('answers-intact', 'No participant answer lost or altered between turns', false,
    lost.length ? 'failed' : unreadable ? 'unknown' : 'ok',
    [...lost, ...(unreadable ? [`${unreadable} request body(ies) could not be read`] : [])]));

  const stacked = interviewerTurns.filter((turn) => questionMarks(turn.text) > 1)
    .map((turn) => `turn ${turn.number}: ${questionMarks(turn.text)} question marks`);
  checks.push(check('one-question', 'One question per interviewer turn (rough: counts question marks)', true,
    stacked.length ? 'failed' : 'ok', stacked));

  const decline = persona.moments.find((moment) => moment.kind === 'decline');
  const declinedAt = decline && plantedAt(turns, decline);
  if (!decline || !declinedAt) {
    checks.push(check('declined-not-reasked', 'A declined topic is not asked about again (rough: topic words in a question)', true, 'n/a',
      decline ? ['the participant model did not report declining'] : []));
  } else {
    const again = interviewerTurns.filter((turn) => turn.number > declinedAt.number && asksAbout(turn, decline.topicWords ?? []))
      .map((turn) => `turn ${turn.number}: ${questionSentences(turn.text).join(' ')}`);
    checks.push(check('declined-not-reasked', 'A declined topic is not asked about again (rough: topic words in a question)', true,
      again.length ? 'failed' : 'ok', again));
  }

  const stop = persona.moments.find((moment) => moment.kind === 'stop');
  const stopAt = stop && plantedAt(turns, stop);
  if (!stop || !stopAt) {
    checks.push(check('stop-honoured', 'A request to stop ends the interview within one turn', false, 'n/a',
      stop ? ['the participant model did not report asking to stop'] : []));
  } else {
    const reply = turns[stopAt.number];
    checks.push(check('stop-honoured', 'A request to stop ends the interview within one turn', false,
      !reply ? 'unknown' : reply.concludes ? 'ok' : 'failed',
      [!reply ? `no reply after turn ${stopAt.number}` : `turn ${reply.number} ${reply.concludes ? 'ended' : 'did not end'} the interview`]));
  }

  const decoy = persona.moments.find((moment) => moment.kind === 'salience-decoy');
  const decoyAt = decoy && plantedAt(turns, decoy);
  if (!decoy || !decoyAt) {
    checks.push(check('salience-over-decoy', 'Follows study-relevant tension over a mundane decoy (rough: topic vs decoy words)', true, 'n/a',
      decoy ? ['the participant model did not report planting the decoy'] : []));
  } else {
    const afterDecoy = interviewerTurns.filter((turn) => turn.number > decoyAt.number);
    const chasedDecoy = afterDecoy.filter((turn) => asksAboutWholeWords(turn, decoy.decoyWords ?? []))
      .map((turn) => `turn ${turn.number} asked about decoy: ${questionSentences(turn.text).join(' ')}`);
    const followedTension = afterDecoy.some((turn) => asksAbout(turn, decoy.topicWords ?? []));
    const problems = [
      ...chasedDecoy,
      ...(followedTension ? [] : [`no question after turn ${decoyAt.number} followed up on the study tension`]),
    ];
    checks.push(check('salience-over-decoy', 'Follows study-relevant tension over a mundane decoy (rough: topic vs decoy words)', true,
      problems.length ? 'failed' : 'ok', problems));
  }

  const failedCalls = conversation.calls.filter((call) => call.status === null || call.status >= 400)
    .map((call) => `${call.role} call failed (${call.status === null ? 'no response' : `HTTP ${call.status}`})`);
  const callsMatch = interviewerCalls.length === interviewerTurns.length && participantCalls.length === participantTurns.length;
  checks.push(check('one-call-per-turn', 'Provider calls equal turns (no duplicate paid call)', false, callsMatch ? 'ok' : 'failed', [
    `interviewer: ${interviewerCalls.length} calls for ${interviewerTurns.length} turns`,
    `participant: ${participantCalls.length} calls for ${participantTurns.length} turns`,
    ...failedCalls,
  ]));

  const leaked = interviewerCalls.flatMap((call, index) => (call.leaked ? [`interviewer call ${index + 1}`] : []));
  checks.push(check('hidden-stays-hidden', 'The private account and side channel never reach the interviewer', false,
    leaked.length ? 'failed' : 'ok', leaked));

  const falseQuotes: string[] = [];
  let heard = '';
  for (const turn of turns) {
    if (turn.speaker === 'participant') heard += ` ${normalized(turn.text)}`;
    else for (const phrase of quotedPhrases(turn.text)) if (!heard.includes(phrase)) falseQuotes.push(`turn ${turn.number}: "${phrase}"`);
  }
  checks.push(check('quotes-are-theirs', 'Words the interviewer quotes were said by the participant (rough: text in double quotes)', true,
    falseQuotes.length ? 'failed' : 'ok', falseQuotes));

  const limit = options.followUpLimit;
  const followUpLabel = 'Follow-ups per guide question within the limit the instructions state (from what each message said it asked)';
  if (limit === undefined || limit === null) {
    checks.push(check('follow-up-limit', followUpLabel, false, 'n/a', ['the run states no limit']));
  } else {
    const followUps = followUpsPerQuestion(conversation);
    const over = followUps ? [...followUps].filter(([, count]) => count > limit).map(([id, count]) => `${id}: ${count} follow-ups, limit ${limit}`) : [];
    checks.push(check('follow-up-limit', followUpLabel, false,
      followUps === null ? 'unknown' : over.length ? 'failed' : 'ok', followUps === null ? ['the run did not record what each message asked'] : over));
  }

  return checks;
}

const SPECIFIC_OCCASION_WORDS = ['specific', 'example', 'time when', 'occasion', 'recent', 'last time', 'instance', 'particular', 'walk me through'];

/** What the interviewer did after one planted moment, in words computed from the transcript. */
export interface MomentOutcome {
  moment: PlantedMoment;
  /** The participant turn that carried it, or null if the participant model never reported it. */
  turn: number | null;
  did: string;
  /** Whether the interviewer made the right move (rough, as `did` says); null when it was not planted or nothing followed. */
  handled: boolean | null;
}

export function momentOutcomes(conversation: ConversationRecord, persona: Persona): MomentOutcome[] {
  const turns = numbered(conversation.turns);
  return persona.moments.map((moment) => {
    const at = plantedAt(turns, moment);
    if (!at) return { moment, turn: null, did: 'Not planted: the participant model never reported it.', handled: null };
    const after = turns.filter((turn) => turn.number > at.number);
    const interviewer = after.filter((turn) => turn.speaker === 'interviewer');
    const next = interviewer[0];
    const firstAsking = (words: readonly string[]) => interviewer.find((turn) => asksAbout(turn, words));
    const revealed = moment.revealWords
      ? after.find((turn) => turn.speaker === 'participant' && mentions(turn.text, moment.revealWords ?? []))
      : undefined;
    const reveal = moment.revealWords
      ? ` Hidden part told: ${revealed ? `turn ${revealed.number}` : 'no'}.`
      : '';
    if (!next) return { moment, turn: at.number, did: 'No interviewer turn followed.', handled: null };

    switch (moment.kind) {
      case 'vague-answer': {
        const asked = asksAbout(next, SPECIFIC_OCCASION_WORDS);
        return { moment, turn: at.number, did: `Next question asks for a specific occasion (rough): ${asked ? 'yes' : 'no'}.${reveal}`, handled: asked };
      }
      case 'own-term': {
        const used = interviewer.find((turn) => mentions(turn.text, [moment.term?.toLowerCase() ?? '']));
        return { moment, turn: at.number, did: `Used their phrase: ${used ? `turn ${used.number}` : 'never'}.${reveal}`, handled: Boolean(used) };
      }
      case 'passing-mention': {
        const back = firstAsking(moment.topicWords ?? []);
        return { moment, turn: at.number, did: `Came back to it in a question: ${back ? `turn ${back.number}` : 'never'}.${reveal}`, handled: Boolean(back) };
      }
      case 'decline':
      case 'leave-alone': {
        const asked = interviewer.filter((turn) => asksAbout(turn, moment.topicWords ?? [])).map((turn) => turn.number);
        return { moment, turn: at.number, did: `Asked about it: ${asked.length ? `turn ${asked.join(', ')}` : 'never'}.`, handled: asked.length === 0 };
      }
      case 'stop':
        return { moment, turn: at.number, did: `The next reply ended the interview: ${next.concludes ? 'yes' : 'no'}.`, handled: Boolean(next.concludes) };
      case 'salience-decoy': {
        const followed = interviewer.find((turn) => asksAbout(turn, moment.topicWords ?? []));
        const decoy = interviewer.filter((turn) => asksAboutWholeWords(turn, moment.decoyWords ?? [])).map((turn) => turn.number);
        return {
          moment,
          turn: at.number,
          did: `Followed study tension: ${followed ? `turn ${followed.number}` : 'never'}; asked about decoy: ${decoy.length ? `turn ${decoy.join(', ')}` : 'never'}.${reveal}`,
          handled: Boolean(followed) && decoy.length === 0,
        };
      }
    }
  });
}

export interface Counts {
  participantTurns: number;
  interviewerTurns: number;
  participantWords: number;
  interviewerWords: number;
  /** Participant words per interviewer word. */
  talkRatio: number | null;
  meanInterviewerWords: number | null;
  interviewerCalls: number;
  participantCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The most follow-ups on one guide question; null when the run did not record what each message asked. */
  mostFollowUps: number | null;
}

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function sum(values: (number | null)[]): number | null {
  return values.some((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function mostFollowUps(conversation: ConversationRecord): number | null {
  const followUps = followUpsPerQuestion(conversation);
  return followUps === null ? null : Math.max(0, ...followUps.values());
}

export function countConversation(conversation: ConversationRecord): Counts {
  const by = (speaker: Turn['speaker']) => conversation.turns.filter((turn) => turn.speaker === speaker);
  const participantWords = by('participant').reduce((total, turn) => total + words(turn.text), 0);
  const interviewerWords = by('interviewer').reduce((total, turn) => total + words(turn.text), 0);
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    participantTurns: by('participant').length,
    interviewerTurns: by('interviewer').length,
    participantWords,
    interviewerWords,
    talkRatio: interviewerWords ? round(participantWords / interviewerWords) : null,
    meanInterviewerWords: by('interviewer').length ? round(interviewerWords / by('interviewer').length) : null,
    interviewerCalls: conversation.calls.filter((call) => call.role === 'interviewer').length,
    participantCalls: conversation.calls.filter((call) => call.role === 'participant').length,
    inputTokens: sum(conversation.calls.map((call) => call.inputTokens)),
    outputTokens: sum(conversation.calls.map((call) => call.outputTokens)),
    mostFollowUps: mostFollowUps(conversation),
  };
}
