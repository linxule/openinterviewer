// The number of calls and an estimate of tokens, printed before a paid run.

import { buildGreetingPrompt, buildInterviewSystemPrompt } from '@/lib/prompts';
import { interviewResponseSchema } from '@/lib/providerSchemas';
import type { EvalSetup } from './harness';
import { InterviewState } from './interviewer';
import { participantPrompt } from './participant';
import { evalStudy } from './study';

const ASSUMED_ANSWER_CHARS = 400;
const ASSUMED_QUESTION_CHARS = 250;
const ASSUMED_INTERVIEWER_OUTPUT_TOKENS = 400;
const ASSUMED_PARTICIPANT_OUTPUT_TOKENS = 150;
const CHARS_PER_TOKEN = 4;

export interface Plan {
  interviewerCalls: number;
  participantCalls: number;
  interviewerInputTokens: number;
  interviewerOutputTokens: number;
  participantInputTokens: number;
  participantOutputTokens: number;
}

/** An upper bound: every persona runs to the turn cap. */
export function planRun(setup: Pick<EvalSetup, 'interviewer' | 'instructions' | 'maxTurns' | 'personas'>): Plan {
  const study = evalStudy(setup.interviewer, setup.instructions);
  const state = new InterviewState(study, 0);
  const system = buildInterviewSystemPrompt(study, state.profile, state.progress, '').length + JSON.stringify(interviewResponseSchema).length;
  const greeting = buildGreetingPrompt(study).length;
  const turns = setup.maxTurns;
  const personas = setup.personas.length;
  let interviewerChars = greeting * personas;
  let participantChars = 0;
  for (const persona of setup.personas) {
    const prompt = participantPrompt(persona, turns).length;
    for (let k = 1; k <= turns; k += 1) {
      interviewerChars += system + k * ASSUMED_ANSWER_CHARS + k * (ASSUMED_ANSWER_CHARS + ASSUMED_QUESTION_CHARS);
      participantChars += prompt + k * ASSUMED_QUESTION_CHARS + (k - 1) * ASSUMED_ANSWER_CHARS;
    }
  }
  return {
    interviewerCalls: personas * (turns + 1),
    participantCalls: personas * turns,
    interviewerInputTokens: Math.ceil(interviewerChars / CHARS_PER_TOKEN),
    interviewerOutputTokens: personas * (turns + 1) * ASSUMED_INTERVIEWER_OUTPUT_TOKENS,
    participantInputTokens: Math.ceil(participantChars / CHARS_PER_TOKEN),
    participantOutputTokens: personas * turns * ASSUMED_PARTICIPANT_OUTPUT_TOKENS,
  };
}

export function describePlan(setup: Pick<EvalSetup, 'interviewer' | 'participant' | 'instructions' | 'maxTurns' | 'personas'>): string {
  const plan = planRun(setup);
  const n = (value: number) => value.toLocaleString('en-GB');
  return [
    `Interview evaluation plan: ${setup.personas.length} personas, turn cap ${setup.maxTurns}, upper bound (every persona runs to the cap).`,
    `  interviewer ${setup.interviewer.provider}:${setup.interviewer.model}: at most ${plan.interviewerCalls} calls, about ${n(plan.interviewerInputTokens)} input and ${n(plan.interviewerOutputTokens)} output tokens`,
    `  participant ${setup.participant.provider}:${setup.participant.model}: at most ${plan.participantCalls} calls, about ${n(plan.participantInputTokens)} input and ${n(plan.participantOutputTokens)} output tokens`,
    `  total: at most ${plan.interviewerCalls + plan.participantCalls} calls`,
    `Tokens are characters / ${CHARS_PER_TOKEN}, from the real prompt builders and assumed turns of ${ASSUMED_ANSWER_CHARS} (answer) and ${ASSUMED_QUESTION_CHARS} (question) characters;`,
    `output assumes ${ASSUMED_INTERVIEWER_OUTPUT_TOKENS} tokens per interviewer reply including reasoning. Prices are not included: read them from the provider listings.`,
  ].join('\n');
}
