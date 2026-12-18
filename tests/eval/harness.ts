// Runs each persona's conversation: participant model, then the app's
// interviewer, turn by turn, until the interviewer concludes, the participant
// finishes after asking to stop, the turn cap is reached, or a call fails.
// Nothing is retried.

import { classifySmokeFailure } from '../smoke/smokeFailure';
import { answerTurn, greet, InterviewState, interviewerAdapter, pastInputLimit } from './interviewer';
import { parseParticipantReply, participantMessages, participantModel, participantPrompt, SIDE_CHANNEL } from './participant';
import { evalStudy } from './study';
import type { ConversationRecord, EvalGuideMode, ModelChoice, Persona, Role, RunRecord, Turn } from './types';
import { recordingWire } from './wire';

export interface EvalSetup {
  label: string;
  mode: RunRecord['mode'];
  interviewer: ModelChoice;
  participant: ModelChoice;
  instructions: RunRecord['instructions'];
  /** Maximum participant answers; the interviewer is told to close before this runs out. */
  maxTurns: number;
  /** The conversation's length limit in characters; the product's is MODEL_INPUT_CHARS. */
  inputLimit: number;
  addedInstructions: RunRecord['addedInstructions'];
  followUpLimit: number | null;
  /** Conversations per persona; each is a separate sample from both models. */
  repeats: number;
  /** Whether the synthetic study's main guide items are questions or aspects; defaults to 'questions'. */
  guideMode?: EvalGuideMode;
  personas: readonly Persona[];
  keys: Record<Role, string>;
  /** Where each role's requests go for one persona's conversation. */
  transport(persona: Persona): Record<Role, typeof fetch>;
}

const CLOCK = 1_700_000_000_000;

/** Text that must never reach the interviewer. */
function hiddenText(persona: Persona): string[] {
  return [SIDE_CHANNEL, persona.account.split('\n')[0], ...persona.moments.map((moment) => moment.instruction.slice(0, 60))];
}

/** A failure class and, for a participant SDK error, its HTTP status: never a message or body. */
function failureLabel(error: unknown): string {
  const failure = classifySmokeFailure(error);
  if (failure.class === 'ProviderFailure') return `${failure.class}/${failure.kind}`;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? `${failure.class} (HTTP ${status})` : failure.class;
}

async function runConversation(persona: Persona, repeat: number, setup: EvalSetup): Promise<ConversationRecord> {
  const wire = recordingWire(setup.transport(persona), hiddenText(persona));
  const study = evalStudy(setup.interviewer, setup.instructions, setup.addedInstructions, setup.guideMode ?? 'questions');
  const state = new InterviewState(study, CLOCK, setup);
  const turns: Turn[] = [];
  const stopIds = new Set(persona.moments.filter((moment) => moment.kind === 'stop').map((moment) => moment.id));
  const end = (ending: ConversationRecord['ending'], error?: string): ConversationRecord => ({
    personaId: persona.id, repeat, ending, ...(error ? { error } : {}), turns, calls: wire.calls,
  });

  const appFetch = globalThis.fetch;
  globalThis.fetch = wire.interviewerFetch;
  let phase = 'greeting';
  try {
    const adapter = interviewerAdapter(setup.interviewer, setup.keys.interviewer);
    const participant = participantModel(setup.participant, setup.keys.participant, wire.participantFetch);
    const opening = await greet(adapter, state);
    turns.push({ speaker: 'interviewer', text: opening.text, concludes: opening.concludes, covered: opening.covered, asks: opening.asks });
    if (opening.concludes) return end('concluded');

    for (let answerNumber = 1; answerNumber <= setup.maxTurns; answerNumber += 1) {
      phase = 'participant';
      const raw = await participant(participantPrompt(persona, answerNumber), participantMessages(turns));
      const reply = parseParticipantReply(raw, persona);
      if (!reply.text) return end('error', 'participant gave no answer');
      turns.push({ speaker: 'participant', text: reply.text, planted: reply.planted, sideChannel: reply.sideChannel });

      if (pastInputLimit(state, reply.text, setup.inputLimit)) return end('input-full');

      phase = 'interviewer';
      wire.expectAnswers(turns.filter((turn) => turn.speaker === 'participant').map((turn) => turn.text));
      const response = await answerTurn(adapter, state, reply.text);
      turns.push({ speaker: 'interviewer', text: response.text, concludes: response.concludes, covered: response.covered, asks: response.asks });
      if (response.concludes) return end('concluded');
      // The app's Finish button: a participant who asked to stop leaves after one reply.
      if (reply.planted.some((id) => stopIds.has(id))) return end('participant-finished');
    }
    return end('turn-limit');
  } catch (error) {
    return end('error', `${phase} failed: ${failureLabel(error)}`);
  } finally {
    globalThis.fetch = appFetch;
  }
}

/** One persona at a time, because the interviewer's requests are observed through the global fetch. */
export async function runEval(setup: EvalSetup): Promise<RunRecord> {
  const conversations: ConversationRecord[] = [];
  for (const persona of setup.personas) {
    for (let repeat = 1; repeat <= setup.repeats; repeat += 1) conversations.push(await runConversation(persona, repeat, setup));
  }
  return {
    label: setup.label,
    createdAt: new Date().toISOString(),
    mode: setup.mode,
    interviewer: setup.interviewer,
    participant: setup.participant,
    instructions: setup.instructions,
    maxTurns: setup.maxTurns,
    inputLimit: setup.inputLimit,
    addedInstructions: setup.addedInstructions,
    followUpLimit: setup.followUpLimit,
    repeats: setup.repeats,
    guideMode: setup.guideMode ?? 'questions',
    personas: [...setup.personas],
    conversations,
  };
}
