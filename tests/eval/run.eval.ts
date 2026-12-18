// The interview evaluation, single-model or sequential multi-model matrix.
// Never part of `npm run check` or any lane: it runs only through `npm run eval`
// with EVAL_INTERVIEWER or EVAL_MODELS set (or EVAL_DRY=1 for the scripted
// models, which costs nothing).
//
// A simulated participant (a model playing a persona from tests/eval/personas)
// is interviewed by the app's own adapter and prompt builders, on the
// provider's own API. Single-model runs write run.json, index.md, one
// transcript page per persona with planted moments in the margin, and
// comparison.md when EVAL_BASELINE names an earlier run.json. Multi-model
// matrix runs (EVAL_MODELS) execute each model sequentially and write per-model
// subdirectories plus a top-level matrix.json and matrix.md.
//
// Settings:
//   EVAL_INTERVIEWER=<provider>:<model>   single interviewer under test (claude, openai, gemini, openrouter)
//   EVAL_MODELS=<p>:<m>,<p>:<m>,...       sequential multi-model interviewer benchmark matrix
//   EVAL_PARTICIPANT=<provider>:<model>   the participant model (defaults to the first matrix model when EVAL_MODELS is set)
//   EVAL_GO=1                             make the calls; without it the plan is printed and nothing is called
//   EVAL_INSTRUCTIONS=<file>              the study's interviewer instructions for this run (default: a new study's default instructions)
//   EVAL_GUIDE=questions|aspects          main guide items as questions (default) or aspect inquiry territories
//   EVAL_BASELINE=<run.json>              an earlier run to compare this one with
//   EVAL_PERSONAS=<id>,<id>               a subset (default: all seven)
//   EVAL_INPUT_CHARS=<n>                  the conversation's length limit (default the product's MODEL_INPUT_CHARS); the
//                                         interviewer is told to close at 80% of it and the run ends `input-full` past it
//   EVAL_MAX_TURNS=<n>                    budget in participant answers (default 40); if the interviewer ignores the closing cue, the run ends `turn-limit`
//   EVAL_ADD_INSTRUCTIONS=<file>          a block added after the instructions (a pace, for example); a first line "# Title" is its title
//   EVAL_FOLLOW_UP_LIMIT=<n>              the most follow-ups per guide question that block allows; the follow-up check runs only when set
//   EVAL_REPEATS=<n>                      conversations per persona (default 1); the index and comparison tally them
//   EVAL_LABEL, EVAL_OUT                  the run's name and output directory (default under $TMPDIR/oi-eval)
// Keys come from the environment: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY,
// whichever the providers need. They are never printed or written.

import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'vitest';
import { MODEL_INPUT_CHARS } from '@/lib/prompts/interview';
import { countConversation } from './checks';
import { DRY_INTERVIEWER, DRY_KEYS, DRY_PARTICIPANT, dryTransport } from './dry';
import { runEval, type EvalSetup } from './harness';
import {
  formatModelSpec,
  inspectRequiredKeys,
  parseEvalModels,
  parseModelChoice,
  requireApiKeys,
  runEvalMatrix,
  writeRunPages,
  type MatrixEvalSetup,
} from './matrix';
import { PERSONAS } from './personas';
import { describeMatrixPlan, describePlan } from './plan';
import { checksOfRunConversation } from './render';
import { EVAL_GUIDE_MODES, type EvalGuideMode, type ModelChoice, type RunRecord } from './types';

const env = process.env;
const dry = env.EVAL_DRY === '1';

/** A block of instructions from a file: a first line "# Title" is its title, the rest its text. */
function addedBlock(file: string): NonNullable<EvalSetup['addedInstructions']> {
  const raw = readFileSync(file, 'utf8').trim();
  const heading = /^#\s+(.+)\n+/.exec(raw);
  return { source: basename(file), title: heading ? heading[1].trim() : '', text: heading ? raw.slice(heading[0].length).trim() : raw };
}

interface CommonSettings {
  label: string;
  instructions: RunRecord['instructions'];
  addedInstructions: RunRecord['addedInstructions'];
  followUpLimit: number | null;
  maxTurns: number;
  inputLimit: number;
  repeats: number;
  guideMode: EvalGuideMode;
  personas: typeof PERSONAS;
}

function commonFromEnv(matrix: boolean): CommonSettings {
  const wanted = env.EVAL_PERSONAS?.split(',').map((id) => id.trim()).filter(Boolean);
  const unknown = wanted?.filter((id) => !PERSONAS.some((persona) => persona.id === id)) ?? [];
  if (unknown.length) throw new Error(`unknown persona: ${unknown.join(', ')}`);
  const personas = wanted ? PERSONAS.filter((persona) => wanted.includes(persona.id)) : PERSONAS;
  const maxTurns = Number(env.EVAL_MAX_TURNS ?? 40);
  if (!Number.isInteger(maxTurns) || maxTurns < 1) throw new Error('EVAL_MAX_TURNS must be a positive integer');
  const repeats = Number(env.EVAL_REPEATS ?? 1);
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error('EVAL_REPEATS must be a positive integer');
  const inputLimit = Number(env.EVAL_INPUT_CHARS ?? MODEL_INPUT_CHARS);
  if (!Number.isInteger(inputLimit) || inputLimit < 1 || inputLimit > MODEL_INPUT_CHARS) {
    throw new Error(`EVAL_INPUT_CHARS must be a positive integer no larger than ${MODEL_INPUT_CHARS}`);
  }
  const followUpLimit = env.EVAL_FOLLOW_UP_LIMIT?.trim() ? Number(env.EVAL_FOLLOW_UP_LIMIT) : null;
  if (followUpLimit !== null && (!Number.isInteger(followUpLimit) || followUpLimit < 0)) throw new Error('EVAL_FOLLOW_UP_LIMIT must be a whole number');
  const rawGuide = env.EVAL_GUIDE?.trim();
  if (rawGuide && !(EVAL_GUIDE_MODES as readonly string[]).includes(rawGuide)) {
    throw new Error(`EVAL_GUIDE must be one of: ${EVAL_GUIDE_MODES.join(', ')}`);
  }
  const guideMode: EvalGuideMode = rawGuide === 'aspects' ? 'aspects' : 'questions';
  const addedFile = env.EVAL_ADD_INSTRUCTIONS?.trim();
  const addedInstructions = addedFile ? addedBlock(addedFile) : null;
  const file = env.EVAL_INSTRUCTIONS?.trim();
  const instructions = file ? { source: basename(file), text: readFileSync(file, 'utf8').trim() } : null;
  const stem = (path: string) => basename(path).replace(/\.[^.]+$/, '');
  const label = env.EVAL_LABEL?.trim()
    || `${instructions ? stem(file as string) : 'default'}${addedFile ? `+${stem(addedFile)}` : ''}${matrix ? '-matrix' : ''}${guideMode === 'aspects' ? '-aspects' : ''}${dry ? '-dry' : ''}`;
  return { label, instructions, addedInstructions, followUpLimit, maxTurns, inputLimit, repeats, guideMode, personas };
}

type ResolvedCommand =
  | { kind: 'single'; setup: Omit<EvalSetup, 'keys'>; requiredModels: ModelChoice[] }
  | { kind: 'matrix'; setup: Omit<MatrixEvalSetup, 'keyFor'>; requiredModels: ModelChoice[] };

function resolveCommand(): ResolvedCommand {
  const hasMatrix = Boolean(env.EVAL_MODELS?.trim()) || (env.EVAL_MODELS !== undefined && !env.EVAL_INTERVIEWER?.trim());
  const common = commonFromEnv(hasMatrix);
  const appFetch = globalThis.fetch;

  if (hasMatrix) {
    const interviewers = parseEvalModels(env.EVAL_MODELS ?? '');
    const participant = dry
      ? (env.EVAL_PARTICIPANT?.trim() ? parseModelChoice(env.EVAL_PARTICIPANT, 'EVAL_PARTICIPANT') : DRY_PARTICIPANT)
      : (env.EVAL_PARTICIPANT?.trim() ? parseModelChoice(env.EVAL_PARTICIPANT, 'EVAL_PARTICIPANT') : interviewers[0]);
    return {
      kind: 'matrix',
      requiredModels: [...interviewers, participant],
      setup: {
        ...common,
        mode: dry ? 'dry' : 'paid',
        interviewers,
        participant,
        transport: dry
          ? (persona) => dryTransport(persona)
          : () => ({ interviewer: appFetch, participant: appFetch }),
      },
    };
  }

  if (dry) {
    const interviewer = env.EVAL_INTERVIEWER?.trim()
      ? parseModelChoice(env.EVAL_INTERVIEWER, 'EVAL_INTERVIEWER')
      : DRY_INTERVIEWER;
    return {
      kind: 'single',
      requiredModels: [interviewer, DRY_PARTICIPANT],
      setup: {
        ...common,
        mode: 'dry',
        interviewer,
        participant: DRY_PARTICIPANT,
        transport: (persona) => dryTransport(persona),
      },
    };
  }

  const interviewer = parseModelChoice(env.EVAL_INTERVIEWER ?? '', 'EVAL_INTERVIEWER');
  const participant = parseModelChoice(env.EVAL_PARTICIPANT ?? '', 'EVAL_PARTICIPANT');
  return {
    kind: 'single',
    requiredModels: [interviewer, participant],
    setup: {
      ...common,
      mode: 'paid',
      interviewer,
      participant,
      transport: () => ({ interviewer: appFetch, participant: appFetch }),
    },
  };
}

function keyStatusLine(models: readonly ModelChoice[]): string {
  const { required, missing } = inspectRequiredKeys(models, env);
  return missing.length === 0
    ? `Required API keys present: ${required.join(', ')}.`
    : `Missing required API key(s) for EVAL_GO=1: ${missing.join(', ')} (required: ${required.join(', ')}).`;
}

function summary(run: RunRecord): string {
  const lines = run.conversations.map((conversation) => {
    const notOk = checksOfRunConversation(run, conversation).filter((check) => check.result === 'failed' || check.result === 'unknown');
    const counts = countConversation(conversation);
    return `  ${conversation.personaId}${(run.repeats ?? 1) > 1 ? ` run ${conversation.repeat ?? 1}` : ''}: ${conversation.ending}${conversation.error ? ` (${conversation.error})` : ''}, `
      + `${counts.interviewerCalls} interviewer and ${counts.participantCalls} participant calls; `
      + `checks not ok: ${notOk.length ? notOk.map((check) => `${check.id} ${check.result}`).join(', ') : 'none'}`;
  });
  const total = (field: 'inputTokens' | 'outputTokens') => run.conversations.reduce<number | null>((sum, conversation) => {
    const value = countConversation(conversation)[field];
    return sum === null || value === null ? null : sum + value;
  }, 0);
  return [`Run ${run.label} (${formatModelSpec(run.interviewer)}):`, ...lines, `  tokens reported: ${total('inputTokens') ?? 'not all reported'} in, ${total('outputTokens') ?? 'not all reported'} out`].join('\n');
}

describe.skipIf(!dry && !env.EVAL_INTERVIEWER && !env.EVAL_MODELS)('interview evaluation', () => {
  it('interviews each persona and writes pages to read', async () => {
    const command = resolveCommand();
    const baseline = env.EVAL_BASELINE?.trim();

    if (command.kind === 'matrix') {
      console.log(describeMatrixPlan(command.setup));
      if (command.setup.mode === 'paid' && env.EVAL_GO !== '1') {
        console.log(keyStatusLine(command.requiredModels));
        console.log('Nothing was called. Set EVAL_GO=1 to make these calls.');
        return;
      }
      // Verify every required provider API key upfront before running model 1.
      const keyFor = command.setup.mode === 'dry'
        ? () => DRY_KEYS.interviewer
        : requireApiKeys(command.requiredModels, env);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const out = env.EVAL_OUT?.trim() || join(tmpdir(), 'oi-eval', `${stamp}-${command.setup.label}`);
      const result = await runEvalMatrix({ ...command.setup, keyFor }, out, baseline);
      const summaries = result.entries.map(({ run }) => summary(run)).join('\n');
      console.log(`${summaries}\nWrote:\n${result.written.map((path) => `  ${path}`).join('\n')}`);
      return;
    }

    console.log(describePlan(command.setup));
    if (command.setup.mode === 'paid' && env.EVAL_GO !== '1') {
      console.log(keyStatusLine(command.requiredModels));
      console.log('Nothing was called. Set EVAL_GO=1 to make these calls.');
      return;
    }
    const keyFor = command.setup.mode === 'dry'
      ? (role: 'interviewer' | 'participant') => DRY_KEYS[role]
      : (() => {
        const lookup = requireApiKeys(command.requiredModels, env);
        return (role: 'interviewer' | 'participant') =>
          lookup(role === 'interviewer' ? command.setup.interviewer : command.setup.participant);
      })();
    const run = await runEval({
      ...command.setup,
      keys: { interviewer: keyFor('interviewer'), participant: keyFor('participant') },
    });
    const out = env.EVAL_OUT?.trim() || join(tmpdir(), 'oi-eval', `${run.createdAt.replace(/[:.]/g, '-')}-${run.label}`);
    const written = writeRunPages(run, out, baseline);
    console.log(`${summary(run)}\nWrote:\n${written.map((path) => `  ${path}`).join('\n')}`);
  });
});
