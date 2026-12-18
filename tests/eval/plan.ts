// The number of calls and an estimate of tokens, printed before a paid run.

import { buildInterviewerPrompt } from '@/lib/prompts/interview';
import { interviewerReplySchema } from '@/lib/providerSchemas';
import type { EvalSetup } from './harness';
import { InterviewState } from './interviewer';
import { participantPrompt } from './participant';
import { evalStudy } from './study';
import type { ModelChoice } from './types';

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

/** An upper bound: every conversation runs to the turn cap. */
type PlanSetup = Pick<EvalSetup, 'interviewer' | 'instructions' | 'maxTurns' | 'personas' | 'repeats'> & Partial<Pick<EvalSetup, 'addedInstructions' | 'inputLimit' | 'guideMode'>>;

export function planRun(setup: PlanSetup): Plan {
  const study = evalStudy(setup.interviewer, setup.instructions, setup.addedInstructions ?? null, setup.guideMode ?? 'questions');
  const opening = buildInterviewerPrompt(new InterviewState(study, 0, setup).input());
  const prompt = opening.system.length + opening.input.length + JSON.stringify(interviewerReplySchema).length;
  const turns = setup.maxTurns;
  const personas = setup.personas.length;
  const repeats = setup.repeats;
  let interviewerChars = 0;
  let participantChars = 0;
  for (const persona of setup.personas) {
    // The opening is turn 0: the same prompt with no conversation yet.
    for (let k = 0; k <= turns; k += 1) interviewerChars += prompt + k * (ASSUMED_ANSWER_CHARS + ASSUMED_QUESTION_CHARS);
    const participant = participantPrompt(persona, turns).length;
    for (let k = 1; k <= turns; k += 1) participantChars += participant + k * ASSUMED_QUESTION_CHARS + (k - 1) * ASSUMED_ANSWER_CHARS;
  }
  return {
    interviewerCalls: repeats * personas * (turns + 1),
    participantCalls: repeats * personas * turns,
    interviewerInputTokens: repeats * Math.ceil(interviewerChars / CHARS_PER_TOKEN),
    interviewerOutputTokens: repeats * personas * (turns + 1) * ASSUMED_INTERVIEWER_OUTPUT_TOKENS,
    participantInputTokens: repeats * Math.ceil(participantChars / CHARS_PER_TOKEN),
    participantOutputTokens: repeats * personas * turns * ASSUMED_PARTICIPANT_OUTPUT_TOKENS,
  };
}

export function describePlan(setup: PlanSetup & Pick<EvalSetup, 'participant'>): string {
  const plan = planRun(setup);
  const n = (value: number) => value.toLocaleString('en-GB');
  return [
    `Interview evaluation plan: ${setup.personas.length} personas, ${setup.repeats} conversation${setup.repeats === 1 ? '' : 's'} each, `
      + `length limit ${setup.inputLimit === undefined ? 'the product\'s' : `${n(setup.inputLimit)} characters`}, fuse ${setup.maxTurns} answers; upper bound (every conversation runs to the fuse).`,
    `  interviewer ${setup.interviewer.provider}:${setup.interviewer.model}: at most ${plan.interviewerCalls} calls, about ${n(plan.interviewerInputTokens)} input and ${n(plan.interviewerOutputTokens)} output tokens`,
    `  participant ${setup.participant.provider}:${setup.participant.model}: at most ${plan.participantCalls} calls, about ${n(plan.participantInputTokens)} input and ${n(plan.participantOutputTokens)} output tokens`,
    `  total: at most ${plan.interviewerCalls + plan.participantCalls} calls`,
    `Tokens are characters / ${CHARS_PER_TOKEN}, from the real prompt builders and assumed turns of ${ASSUMED_ANSWER_CHARS} (answer) and ${ASSUMED_QUESTION_CHARS} (question) characters;`,
    `output assumes ${ASSUMED_INTERVIEWER_OUTPUT_TOKENS} tokens per interviewer reply including reasoning. Prices are not included: read them from the provider listings.`,
  ].join('\n');
}

export interface MatrixPlan {
  models: { interviewer: ModelChoice; plan: Plan }[];
  totals: Plan;
}

type MatrixPlanSetup = Omit<PlanSetup, 'interviewer'> & { interviewers: readonly ModelChoice[] };

export function planMatrix(setup: MatrixPlanSetup): MatrixPlan {
  const models = setup.interviewers.map((interviewer) => ({
    interviewer,
    plan: planRun({ ...setup, interviewer }),
  }));
  const totals = models.reduce<Plan>(
    (acc, { plan }) => ({
      interviewerCalls: acc.interviewerCalls + plan.interviewerCalls,
      participantCalls: acc.participantCalls + plan.participantCalls,
      interviewerInputTokens: acc.interviewerInputTokens + plan.interviewerInputTokens,
      interviewerOutputTokens: acc.interviewerOutputTokens + plan.interviewerOutputTokens,
      participantInputTokens: acc.participantInputTokens + plan.participantInputTokens,
      participantOutputTokens: acc.participantOutputTokens + plan.participantOutputTokens,
    }),
    {
      interviewerCalls: 0,
      participantCalls: 0,
      interviewerInputTokens: 0,
      interviewerOutputTokens: 0,
      participantInputTokens: 0,
      participantOutputTokens: 0,
    },
  );
  return { models, totals };
}

export function describeMatrixPlan(setup: MatrixPlanSetup & Pick<EvalSetup, 'participant'>): string {
  const { models, totals } = planMatrix(setup);
  const n = (value: number) => value.toLocaleString('en-GB');
  return [
    `Interview evaluation matrix plan: ${setup.interviewers.length} interviewer model${setup.interviewers.length === 1 ? '' : 's'} (sequential) × `
      + `${setup.personas.length} personas, ${setup.repeats} conversation${setup.repeats === 1 ? '' : 's'} each, `
      + `length limit ${setup.inputLimit === undefined ? 'the product\'s' : `${n(setup.inputLimit)} characters`}, fuse ${setup.maxTurns} answers; upper bound (every conversation runs to the fuse).`,
    ...models.map(({ interviewer, plan }) =>
      `  interviewer ${interviewer.provider}:${interviewer.model}: at most ${plan.interviewerCalls} calls, about ${n(plan.interviewerInputTokens)} input and ${n(plan.interviewerOutputTokens)} output tokens`),
    `  participant ${setup.participant.provider}:${setup.participant.model} (across ${setup.interviewers.length} model${setup.interviewers.length === 1 ? '' : 's'}): `
      + `at most ${totals.participantCalls} calls, about ${n(totals.participantInputTokens)} input and ${n(totals.participantOutputTokens)} output tokens`,
    `  matrix total: at most ${totals.interviewerCalls + totals.participantCalls} calls, `
      + `about ${n(totals.interviewerInputTokens + totals.participantInputTokens)} input and ${n(totals.interviewerOutputTokens + totals.participantOutputTokens)} output tokens`,
    `Tokens are characters / ${CHARS_PER_TOKEN}, from the real prompt builders and assumed turns of ${ASSUMED_ANSWER_CHARS} (answer) and ${ASSUMED_QUESTION_CHARS} (question) characters;`,
    `output assumes ${ASSUMED_INTERVIEWER_OUTPUT_TOKENS} tokens per interviewer reply including reasoning. Prices are not included: read them from the provider listings.`,
  ].join('\n');
}
