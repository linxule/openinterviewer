// The interview evaluation, paid mode. Never part of `npm run check` or any
// lane: it runs only through `npm run eval` with EVAL_INTERVIEWER set (or
// EVAL_DRY=1 for the scripted models, which costs nothing).
//
// A simulated participant (a model playing a persona from tests/eval/personas)
// is interviewed by the app's own adapter and prompt builders, on the
// provider's own API. The run writes, for a person to read: run.json, index.md,
// one transcript page per persona with planted moments in the margin, and
// comparison.md when EVAL_BASELINE names an earlier run.json.
//
// Settings:
//   EVAL_INTERVIEWER=<provider>:<model>   the interviewer under test (claude, openai, gemini, openrouter)
//   EVAL_PARTICIPANT=<provider>:<model>   the participant model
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
// whichever the two providers need. They are never printed or written.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'vitest';
import { MODEL_INPUT_CHARS } from '@/lib/prompts/interview';
import { isProviderType } from '@/lib/providers';
import { checkConversation, countConversation } from './checks';
import { DRY_INTERVIEWER, DRY_KEYS, DRY_PARTICIPANT, dryTransport } from './dry';
import { runEval, type EvalSetup } from './harness';
import { KEY_ENV } from './interviewer';
import { PERSONAS } from './personas';
import { describePlan } from './plan';
import { pageName, renderComparison, renderConversation, renderIndex } from './render';
import { EVAL_GUIDE_MODES, type EvalGuideMode, type ModelChoice, type RunRecord } from './types';

const env = process.env;
const dry = env.EVAL_DRY === '1';

function choice(name: string): ModelChoice {
  const value = env[name]?.trim() ?? '';
  const at = value.indexOf(':');
  const provider = value.slice(0, at);
  if (at < 1 || !isProviderType(provider) || !value.slice(at + 1)) throw new Error(`${name} must be <provider>:<model>`);
  return { provider, model: value.slice(at + 1) };
}

function key(model: ModelChoice): string {
  const value = env[KEY_ENV[model.provider]]?.trim();
  if (!value) throw new Error(`${KEY_ENV[model.provider]} is not set`);
  return value;
}

/** A block of instructions from a file: a first line "# Title" is its title, the rest its text. */
function addedBlock(file: string): NonNullable<EvalSetup['addedInstructions']> {
  const raw = readFileSync(file, 'utf8').trim();
  const heading = /^#\s+(.+)\n+/.exec(raw);
  return { source: basename(file), title: heading ? heading[1].trim() : '', text: heading ? raw.slice(heading[0].length).trim() : raw };
}

/** The run's settings, and its keys, read only when the calls are about to be made. */
function setupFromEnv(): { setup: Omit<EvalSetup, 'keys'>; keys: () => EvalSetup['keys'] } {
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
    || `${instructions ? stem(file as string) : 'default'}${addedFile ? `+${stem(addedFile)}` : ''}${guideMode === 'aspects' ? '-aspects' : ''}${dry ? '-dry' : ''}`;
  const appFetch = globalThis.fetch;
  if (dry) {
    return {
      setup: {
        label, mode: 'dry', interviewer: DRY_INTERVIEWER, participant: DRY_PARTICIPANT, instructions, addedInstructions, followUpLimit, maxTurns, inputLimit, repeats, guideMode, personas,
        transport: (persona) => dryTransport(persona),
      },
      keys: () => DRY_KEYS,
    };
  }
  const interviewer = choice('EVAL_INTERVIEWER');
  const participant = choice('EVAL_PARTICIPANT');
  return {
    setup: {
      label, mode: 'paid', interviewer, participant, instructions, addedInstructions, followUpLimit, maxTurns, inputLimit, repeats, guideMode, personas,
      transport: () => ({ interviewer: appFetch, participant: appFetch }),
    },
    keys: () => ({ interviewer: key(interviewer), participant: key(participant) }),
  };
}

function write(run: RunRecord, out: string): string[] {
  mkdirSync(out, { recursive: true });
  const written = [join(out, 'run.json'), join(out, 'index.md')];
  writeFileSync(written[0], `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(written[1], renderIndex(run));
  for (const conversation of run.conversations) {
    const page = join(out, pageName(run, conversation));
    writeFileSync(page, renderConversation(run, conversation));
    written.push(page);
  }
  const baseline = env.EVAL_BASELINE?.trim();
  if (baseline) {
    const page = join(out, 'comparison.md');
    writeFileSync(page, renderComparison(JSON.parse(readFileSync(baseline, 'utf8')) as RunRecord, run));
    written.push(page);
  }
  return written;
}

function summary(run: RunRecord): string {
  const lines = run.conversations.map((conversation) => {
    const persona = run.personas.find((candidate) => candidate.id === conversation.personaId);
    const notOk = persona ? checkConversation(conversation, persona, { followUpLimit: run.followUpLimit }).filter((check) => check.result === 'failed' || check.result === 'unknown') : [];
    const counts = countConversation(conversation);
    return `  ${conversation.personaId}${(run.repeats ?? 1) > 1 ? ` run ${conversation.repeat ?? 1}` : ''}: ${conversation.ending}${conversation.error ? ` (${conversation.error})` : ''}, `
      + `${counts.interviewerCalls} interviewer and ${counts.participantCalls} participant calls; `
      + `checks not ok: ${notOk.length ? notOk.map((check) => `${check.id} ${check.result}`).join(', ') : 'none'}`;
  });
  const total = (field: 'inputTokens' | 'outputTokens') => run.conversations.reduce<number | null>((sum, conversation) => {
    const value = countConversation(conversation)[field];
    return sum === null || value === null ? null : sum + value;
  }, 0);
  return [`Run ${run.label}:`, ...lines, `  tokens reported: ${total('inputTokens') ?? 'not all reported'} in, ${total('outputTokens') ?? 'not all reported'} out`].join('\n');
}

describe.skipIf(!dry && !env.EVAL_INTERVIEWER)('interview evaluation', () => {
  it('interviews each persona and writes pages to read', async () => {
    const { setup, keys } = setupFromEnv();
    console.log(describePlan(setup));
    if (setup.mode === 'paid' && env.EVAL_GO !== '1') {
      console.log('Nothing was called. Set EVAL_GO=1 to make these calls.');
      return;
    }
    const run = await runEval({ ...setup, keys: keys() });
    const out = env.EVAL_OUT?.trim() || join(tmpdir(), 'oi-eval', `${run.createdAt.replace(/[:.]/g, '-')}-${run.label}`);
    const written = write(run, out);
    console.log(`${summary(run)}\nWrote:\n${written.map((path) => `  ${path}`).join('\n')}`);
  });
});
