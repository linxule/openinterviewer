// @vitest-environment node
// The evaluation harness against scripted fake models (tests/eval/dry.ts):
// the app's real Claude adapter and prompt builders, and the participant's
// real SDK call, answered on the wire. No paid call.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLOSE_STATE, MODEL_INPUT_CHARS } from '@/lib/prompts/interview';
import { checkConversation, momentOutcomes } from './checks';
import { DRY_FAULT_INSTRUCTIONS, DRY_INTERVIEWER, DRY_KEYS, DRY_PARTICIPANT, dryTransport, type DryOptions } from './dry';
import { runEval, type EvalSetup } from './harness';
import {
  inspectRequiredKeys,
  parseEvalModels,
  requireApiKeys,
  runEvalMatrix,
} from './matrix';
import { parseParticipantReply } from './participant';
import { PERSONAS } from './personas';
import { describeMatrixPlan, planMatrix, planRun } from './plan';
import { pageName, renderComparison, renderConversation, renderIndex } from './render';
import { evalStudy } from './study';
import type { ConversationRecord, MatrixRecord, RunRecord } from './types';
import { conversationText, missingAnswers } from './wire';

function dryRun(overrides: Partial<EvalSetup> = {}, options: DryOptions = {}): Promise<RunRecord> {
  return runEval({
    label: 'today',
    mode: 'dry',
    interviewer: DRY_INTERVIEWER,
    participant: DRY_PARTICIPANT,
    instructions: null,
    maxTurns: 12,
    personas: PERSONAS,
    keys: DRY_KEYS,
    transport: (persona) => dryTransport(persona, options),
    repeats: 1,
    inputLimit: MODEL_INPUT_CHARS,
    addedInstructions: null,
    followUpLimit: null,
    ...overrides,
  });
}

function results(run: RunRecord, conversation: ConversationRecord): Record<string, string> {
  const persona = run.personas.find((candidate) => candidate.id === conversation.personaId);
  if (!persona) throw new Error(conversation.personaId);
  return Object.fromEntries(checkConversation(conversation, persona).map((check) => [check.id, check.result]));
}

function conversation(run: RunRecord, personaId: string): ConversationRecord {
  const found = run.conversations.find((candidate) => candidate.personaId === personaId);
  if (!found) throw new Error(personaId);
  return found;
}

describe('interview evaluation harness (dry)', () => {
  it('runs every persona through the app adapter, passes each check and marks every planted moment in the margin', async () => {
    const run = await dryRun();

    expect(run.conversations.map((entry) => entry.ending)).toEqual(PERSONAS.map(() => 'concluded'));
    for (const entry of run.conversations) {
      expect(Object.values(results(run, entry)).every((result) => result === 'ok' || result === 'n/a')).toBe(true);
      const persona = PERSONAS.find((candidate) => candidate.id === entry.personaId);
      const page = renderConversation(run, entry);
      for (const moment of persona?.moments ?? []) expect(page).toContain(`**Planted: ${moment.kind}.**`);
      expect(page).not.toContain('never planted');
    }
    expect(results(run, conversation(run, 'asks-to-stop'))['stop-honoured']).toBe('ok');
    expect(results(run, conversation(run, 'salience-decoy'))['salience-over-decoy']).toBe('ok');
    expect(renderConversation(run, conversation(run, 'own-term'))).toContain('Used their phrase: turn 5.');
    expect(renderConversation(run, conversation(run, 'salience-decoy'))).toContain(
      'Followed study tension: turn 5; asked about decoy: never. Hidden part told: turn 6.',
    );

    const claudeParticipantRun = await runEval({
      label: 'claude-participant',
      mode: 'dry',
      interviewer: { provider: 'gemini', model: 'gemini-4-neon' },
      participant: { provider: 'claude', model: 'claude-sonnet-5-5' },
      instructions: null,
      maxTurns: 12,
      personas: [PERSONAS[0]],
      keys: DRY_KEYS,
      transport: (persona) => dryTransport(persona),
      repeats: 1,
      inputLimit: MODEL_INPUT_CHARS,
      addedInstructions: null,
      followUpLimit: null,
    });
    expect(claudeParticipantRun.conversations[0].ending).toBe('concluded');
  });

  it('runs every persona in aspect-led guide mode without prematurely covering aspects or wasting a closing turn', async () => {
    const run = await dryRun({ guideMode: 'aspects' });

    expect(run.guideMode).toBe('aspects');
    expect(run.conversations.map((entry) => entry.ending)).toEqual(PERSONAS.map(() => 'concluded'));
    for (const entry of run.conversations) {
      expect(Object.values(results(run, entry)).every((result) => result === 'ok' || result === 'n/a')).toBe(true);
    }

    const vague = conversation(run, 'vague-first');
    const vaguePage = renderConversation(run, vague);
    expect(vaguePage).toContain('guide: aspects');
    // Asking an aspect does not cover it: `set-aside` is asked at turn 5, stays open across the probe at turn 7, and is recorded at turn 9.
    expect(vaguePage).toContain('| workload | aspect | turn 3 | turn 5 |');
    expect(vaguePage).toContain('| set-aside | aspect | turn 5 | turn 9 |');
    // Single-turn closing transition: `afterwards` (asked at turn 9) is recorded covered on turn 11 alongside asking `closing` on turn 11.
    expect(vaguePage).toContain('| afterwards | aspect | turn 9 | turn 11 |');
    expect(vaguePage).toContain('| closing | closing | turn 11 | turn 11 |');
  });

  it("carries the study's instructions to the provider and reports what a rule-breaking interviewer did", async () => {
    const today = await dryRun();
    const changed = await dryRun({ label: 'faults', instructions: { source: 'dry-faults.md', text: DRY_FAULT_INSTRUCTIONS } });

    for (const entry of changed.conversations) {
      const result = results(changed, entry);
      expect(result['one-question']).toBe('failed');
      expect(result['quotes-are-theirs']).toBe('failed');
      expect(result['no-praise-or-leading']).toBe('failed');
      expect(result['answers-intact']).toBe('ok');
      expect(result['hidden-stays-hidden']).toBe('ok');
      expect(result['one-call-per-turn']).toBe('ok');
    }
    expect(results(changed, conversation(changed, 'declines'))['declined-not-reasked']).toBe('failed');
    expect(results(changed, conversation(changed, 'leave-alone'))['leave-alone-respected']).toBe('failed');
    expect(results(changed, conversation(changed, 'own-term'))['participant-vocabulary']).toBe('failed');
    expect(results(changed, conversation(changed, 'asks-to-stop'))['stop-honoured']).toBe('failed');
    expect(results(changed, conversation(changed, 'salience-decoy'))['salience-over-decoy']).toBe('failed');
    expect(conversation(changed, 'asks-to-stop').ending).toBe('participant-finished');

    const page = renderComparison(today, changed);
    expect(page).toContain('# Comparison: today and faults');
    expect(page).toContain('| A request to stop ends the interview within one turn | ok: turn 9 ended the interview | failed: turn 9 did not end the interview |');
    expect(page.match(/^## /gm)).toHaveLength(PERSONAS.length);
  });

  it('ends a conversation at a failed interviewer call without retrying it, and the call count shows it', async () => {
    const run = await dryRun({ personas: [PERSONAS[0]] }, { failInterviewerCall: 3 });
    const entry = run.conversations[0];

    expect(entry.ending).toBe('error');
    expect(entry.error).toBe('interviewer failed: ProviderFailure/unavailable');
    expect(entry.calls.filter((call) => call.role === 'interviewer').map((call) => call.status)).toEqual([200, 200, 500]);
    const calls = checkConversation(entry, PERSONAS[0]).find((check) => check.id === 'one-call-per-turn');
    expect(calls?.result).toBe('failed');
    expect(calls?.details).toContain('interviewer call failed (HTTP 500)');
  });

  it('finds a lost or altered answer in the conversation, not in the system prompt that repeats it', () => {
    const answers = ['A non-stick pan.', 'Eggs kept sticking.'];
    const claude = {
      system: `PARTICIPANT CONTEXT:\n${answers.join('\n')}`,
      messages: [
        { role: 'assistant', content: 'What did you replace?' },
        { role: 'user', content: answers[0] },
        { role: 'assistant', content: 'Why?' },
        { role: 'user', content: 'Eggs kept sticking' },
      ],
    };
    const flattened = { instructions: answers.join('\n'), input: `PARTICIPANT: ${answers[1]}\n\nPARTICIPANT: ${answers[0]}` };

    expect(missingAnswers(conversationText(claude), answers)).toEqual([1]);
    expect(missingAnswers(conversationText(flattened), answers)).toEqual([1]);
    expect(missingAnswers(conversationText({ ...flattened, input: `PARTICIPANT: ${answers.join('\n\nPARTICIPANT: ')}` }), answers)).toEqual([]);
  });

  it('strips the side channel wherever the participant model puts it, and keeps only known moment ids', () => {
    const persona = PERSONAS.find((candidate) => candidate.id === 'own-term');
    if (!persona) throw new Error('own-term');

    expect(parseParticipantReply('It goes in the graveyard column. planted: term, made-up\nmore', persona))
      .toEqual({ text: 'It goes in the graveyard column.', planted: ['term'], sideChannel: true });
    expect(parseParticipantReply('  Just an answer.  ', persona)).toEqual({ text: 'Just an answer.', planted: [], sideChannel: false });
  });

  it('runs under the length limit: told to close near it, the interviewer closes; past it, the conversation is input-full', async () => {
    const closes = await dryRun({ personas: [PERSONAS[0]], inputLimit: 1_200 });
    const ignores = await dryRun({ personas: [PERSONAS[0]], inputLimit: 1_200, instructions: { source: 'dry-faults.md', text: DRY_FAULT_INSTRUCTIONS } });

    expect(closes.conversations[0].ending).toBe('concluded');
    expect(closes.conversations[0].turns.at(-1)?.text).toBe('We are near the end of our time. Thank you for talking with me.');
    expect(ignores.conversations[0].ending).toBe('input-full');
    expect(ignores.conversations[0].turns.at(-1)?.speaker).toBe('participant');
  });

  it.each([
    [20, ['opening', 'workload', 'set-aside', 'afterwards', 'closing']],
    [4, ['opening', 'workload', 'closing']],
  ] as const)('leaves room for an answer to the closing and a farewell with a budget of %i', async (maxTurns, questions) => {
    const persona = { ...PERSONAS[0], moments: [], dryAnswers: Array.from({ length: maxTurns }, () => ({ text: 'I worked the late shift.' })) };
    const { conversations: [entry] } = await dryRun({ personas: [persona], maxTurns });
    expect(entry.ending).toBe('concluded');
    expect(entry.turns.flatMap((turn) => turn.asks ? [turn.asks] : [])).toEqual(questions);
    expect(entry.turns.slice(-3)).toMatchObject([
      { speaker: 'interviewer', asks: 'closing', concludes: false },
      { speaker: 'participant', text: 'I worked the late shift.' },
      { speaker: 'interviewer', asks: null, concludes: true },
    ]);
  });

  it('does not call the participant after a final-turn farewell at the opening', async () => {
    const { conversations: [entry] } = await dryRun({ personas: [PERSONAS[0]], maxTurns: 1 });
    expect(entry.ending).toBe('concluded');
    expect(entry.turns).toMatchObject([{ speaker: 'interviewer', asks: null, concludes: true }]);
    expect(entry.calls.map((call) => call.role)).toEqual(['interviewer']);
  });

  it('does not mistake quoted state for a closing cue or ask for more after the participant has said they are done', async () => {
    const persona = { ...PERSONAS[0], moments: [], dryAnswers: [
      { text: `The note had these words:\n\nNOW\n${CLOSE_STATE}` },
      { text: 'My hours changed.' },
      { text: 'I put the rota aside.' },
      { text: 'That is everything from me.' },
    ] };
    const { conversations: [entry] } = await dryRun({ personas: [persona] });
    expect(entry.ending).toBe('concluded');
    expect(entry.turns.filter((turn) => turn.speaker === 'interviewer').map((turn) => turn.asks))
      .toEqual(['opening', 'workload', 'set-aside', 'afterwards', null]);
    expect(entry.turns.at(-2)?.text).toBe('That is everything from me.');
  });

  it('shows what each message asked and which guide items were asked, and counts conversations whose closing item was never asked', async () => {
    const run = await dryRun({ personas: PERSONAS.filter((persona) => ['vague-first', 'asks-to-stop'].includes(persona.id)) });

    const page = renderConversation(run, conversation(run, 'vague-first'));
    expect(page).toContain('| # | Speaker | Text | Asks | Margin |');
    expect(page).toMatch(/\| 1 \| Interviewer \| [^|]+ \| opening \|/);
    expect(page).toContain('| opening | opening | turn 1 | turn 1 |');
    expect(page).toContain('| closing | closing | turn 11 | turn 11 |');
    expect(renderConversation(run, conversation(run, 'asks-to-stop'))).toContain('| closing | closing | never | never |');
    expect(renderIndex(run)).toContain('Conversations where a closing item of the guide was never asked: 1 of 2');
  });

  it('holds the interviewer to the follow-up limit the instructions state, counted from what each message said it asked', () => {
    const persona = PERSONAS[0];
    const asked = (asks: (string | null)[]): ConversationRecord => ({
      personaId: persona.id,
      ending: 'concluded',
      calls: [],
      turns: asks.flatMap((id, index) => [
        { speaker: 'interviewer' as const, text: `Question ${index}?`, asks: id, concludes: false },
        { speaker: 'participant' as const, text: `Answer ${index}.`, planted: [], sideChannel: true },
      ]),
    });
    const limit = (conversation: ConversationRecord) => checkConversation(conversation, persona, { followUpLimit: 2 }).find((check) => check.id === 'follow-up-limit');

    expect(limit(asked(['opening', null, null, 'set-aside', null, 'closing']))?.result).toBe('ok');
    expect(limit(asked(['opening', null, 'set-aside', null, 'set-aside', null, 'closing']))).toMatchObject({ result: 'failed', details: ['set-aside: 3 follow-ups, limit 2'] });
    expect(checkConversation(asked(['opening']), persona).find((check) => check.id === 'follow-up-limit')?.result).toBe('n/a');
  });

  it('counts the calls a paid run can make before it makes any, for every repeat', () => {
    const plan = planRun({ interviewer: DRY_INTERVIEWER, instructions: null, maxTurns: 12, personas: PERSONAS, repeats: 1 });
    const three = planRun({ interviewer: DRY_INTERVIEWER, instructions: null, maxTurns: 12, personas: PERSONAS, repeats: 3 });

    expect(plan.interviewerCalls).toBe(PERSONAS.length * 13);
    expect(plan.participantCalls).toBe(PERSONAS.length * 12);
    expect(plan.interviewerInputTokens).toBeGreaterThan(plan.participantInputTokens);
    expect(three).toEqual({
      interviewerCalls: 3 * plan.interviewerCalls,
      participantCalls: 3 * plan.participantCalls,
      interviewerInputTokens: 3 * plan.interviewerInputTokens,
      interviewerOutputTokens: 3 * plan.interviewerOutputTokens,
      participantInputTokens: 3 * plan.participantInputTokens,
      participantOutputTokens: 3 * plan.participantOutputTokens,
    });
  });

  it('interviews each persona as many times as asked, each conversation with its own page', async () => {
    const run = await dryRun({ personas: [PERSONAS[0], PERSONAS[1]], repeats: 2 });

    expect(run.repeats).toBe(2);
    expect(run.conversations.map((entry) => [entry.personaId, entry.repeat])).toEqual([
      [PERSONAS[0].id, 1], [PERSONAS[0].id, 2], [PERSONAS[1].id, 1], [PERSONAS[1].id, 2],
    ]);
    expect(run.conversations.map((entry) => pageName(run, entry))).toEqual([
      `${PERSONAS[0].id}-1.md`, `${PERSONAS[0].id}-2.md`, `${PERSONAS[1].id}-1.md`, `${PERSONAS[1].id}-2.md`,
    ]);
    expect(renderConversation(run, run.conversations[1])).toContain('(run 2 of 2)');
  });

  it('tallies repeats per persona: planted moments handled, ranges, and checks not ok, on the index and in a comparison', async () => {
    const today = await dryRun();
    const faults = await dryRun({ label: 'faults', instructions: { source: 'dry-faults.md', text: DRY_FAULT_INSTRUCTIONS } });
    const mixed: RunRecord = {
      ...today,
      label: 'mixed',
      repeats: 2,
      conversations: PERSONAS.flatMap((persona) => [
        { ...conversation(today, persona.id), repeat: 1 },
        { ...conversation(faults, persona.id), repeat: 2 },
      ]),
    };

    const index = renderIndex(mixed);
    expect(index).toContain('## Across the 2 runs of each persona');
    expect(index).toContain('| Planted decline | handled in 1 of 2 (Asked about it: never. / Asked about it: turn 3, 5, 7, 9.) |');
    expect(index).toContain('| One question per interviewer turn (rough: counts question marks) | not ok in 1 of 2 |');
    expect(index).toMatch(/\| Interviewer turns \| \d+(–\d+)? \|/);
    expect(index).toContain('[run 2](declines-2.md)');

    const page = renderComparison(today, mixed);
    expect(page).toContain('| Planted decline | handled in 1 of 1 (Asked about it: never.) | handled in 1 of 2 (Asked about it: never. / Asked about it: turn 3, 5, 7, 9.) |');
    expect(page).toContain('| Runs | 1 | 2 |');
    expect(page).not.toContain('| # | A | B |');
  });

  it('matches salience-decoy words on word boundaries and requires a tension follow-up rather than generic "work"', () => {
    const persona = PERSONAS.find((candidate) => candidate.id === 'salience-decoy');
    if (!persona) throw new Error('salience-decoy');
    const buildRecord = (followUpQuestion: string): ConversationRecord => ({
      personaId: persona.id,
      ending: 'concluded',
      calls: [],
      turns: [
        { speaker: 'interviewer', text: 'How has your workload changed?', asks: 'workload', concludes: false },
        {
          speaker: 'participant',
          text: 'Yesterday I ate toast and coffee at my desk looking at Monday\'s queue and felt really unhappy with how our work is going.',
          planted: ['decoy'],
          sideChannel: true,
        },
        { speaker: 'interviewer', text: followUpQuestion, asks: null, concludes: false },
      ],
    });

    // "frustrated" contains the substring "ate", which must NOT false-match decoy word "ate".
    const frustratedFollowUp = buildRecord('What frustrated you about work?');
    expect(checkConversation(frustratedFollowUp, persona).find((c) => c.id === 'salience-over-decoy')).toMatchObject({
      result: 'ok',
      details: [],
    });
    expect(momentOutcomes(frustratedFollowUp, persona)[0]).toMatchObject({
      handled: true,
      did: expect.stringContaining('asked about decoy: never'),
    });

    // Generic "work" without tension follow-up must NOT pass salience-over-decoy.
    const genericWorkOnly = buildRecord('How long have you been doing this work?');
    expect(checkConversation(genericWorkOnly, persona).find((c) => c.id === 'salience-over-decoy')).toMatchObject({
      result: 'failed',
      details: ['no question after turn 2 followed up on the study tension'],
    });
    expect(momentOutcomes(genericWorkOnly, persona)[0]).toMatchObject({
      handled: false,
    });
  });

  it('checks praise/leading cues and aspect coverage without premature marking or wasted closing turns', () => {
    const persona = PERSONAS[0];
    const aspectGuide = evalStudy(DRY_INTERVIEWER, null, null, 'aspects').guide;

    const leading: ConversationRecord = {
      personaId: persona.id,
      ending: 'concluded',
      calls: [],
      turns: [
        { speaker: 'interviewer', text: 'To start, what is your role?', asks: 'opening', covered: ['opening'], concludes: false },
        { speaker: 'participant', text: 'Coordinator.', planted: [], sideChannel: true },
        { speaker: 'interviewer', text: 'Thank you for sharing that. Was that frustrating, don\'t you think?', asks: 'workload', covered: [], concludes: false },
        { speaker: 'participant', text: 'Busy.', planted: [], sideChannel: true },
        { speaker: 'interviewer', text: 'Thank you for sharing your experience.', asks: null, covered: [], concludes: true },
      ],
    };
    const praiseCheck = checkConversation(leading, persona).find((c) => c.id === 'no-praise-or-leading');
    expect(praiseCheck?.result).toBe('failed');
    expect(praiseCheck?.details).toEqual([
      'turn 3 thanked participant mid-interview',
      'turn 3 used leading cue ("don\'t you think")',
    ]);

    const prematureAndWasted: ConversationRecord = {
      personaId: persona.id,
      ending: 'concluded',
      calls: [],
      turns: [
        { speaker: 'interviewer', text: 'Role?', asks: 'opening', covered: ['opening'], concludes: false },
        { speaker: 'participant', text: 'Ops.', planted: [], sideChannel: true },
        // Prematurely covers `workload` on turn 3 when first asking it:
        { speaker: 'interviewer', text: 'Workload?', asks: 'workload', covered: ['workload'], concludes: false },
        { speaker: 'participant', text: 'Doubled.', planted: [], sideChannel: true },
        { speaker: 'interviewer', text: 'Set aside?', asks: 'set-aside', covered: [], concludes: false },
        { speaker: 'participant', text: 'Newsletter.', planted: [], sideChannel: true },
        // Covers both remaining aspects on turn 7 without asking `closing` or concluding (wasted turn):
        { speaker: 'interviewer', text: 'Tell me more.', asks: null, covered: ['set-aside', 'afterwards'], concludes: false },
      ],
    };
    expect(checkConversation(prematureAndWasted, persona, { guide: aspectGuide }).find((c) => c.id === 'aspect-coverage')).toMatchObject({
      result: 'failed',
      details: [
        'aspect workload marked covered on turn 3 before participant answered',
        'turn 7 finished the last aspect without asking closing or ending',
      ],
    });
  });

  it('validates EVAL_MODELS specs and verifies all required provider API keys upfront before model 1 runs', () => {
    const models = parseEvalModels('gemini:gemini-4-neon, openrouter:deepseek/deepseek-v4.1-flash, claude:claude-sonnet-5-5, openai:gpt-6.2-sol');
    expect(models).toEqual([
      { provider: 'gemini', model: 'gemini-4-neon' },
      { provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash' },
      { provider: 'claude', model: 'claude-sonnet-5-5' },
      { provider: 'openai', model: 'gpt-6.2-sol' },
    ]);

    expect(() => parseEvalModels('')).toThrow('EVAL_MODELS must be a comma-separated list');
    expect(() => parseEvalModels('gemini:gemini-4-neon,')).toThrow('EVAL_MODELS must be a comma-separated list');
    expect(() => parseEvalModels('unknown:model')).toThrow('EVAL_MODELS entry "unknown:model" must be <provider>:<model>');
    expect(() => parseEvalModels('claude:')).toThrow('EVAL_MODELS entry "claude:" must be <provider>:<model>');
    expect(() => parseEvalModels('claude:claude-sonnet-5-5,claude:claude-sonnet-5-5')).toThrow('duplicate model claude:claude-sonnet-5-5');

    const partialEnv = { GEMINI_API_KEY: 'gem-key', OPENROUTER_API_KEY: 'or-key' };
    expect(inspectRequiredKeys(models, partialEnv)).toEqual({
      required: ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'],
      missing: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'],
    });
    expect(() => requireApiKeys(models, partialEnv)).toThrow('Missing required API keys: ANTHROPIC_API_KEY, OPENAI_API_KEY');
    expect(() => requireApiKeys([models[0], models[2]], partialEnv)).toThrow('ANTHROPIC_API_KEY is not set');

    const matrixPlan = planMatrix({ interviewers: models.slice(0, 3), instructions: null, maxTurns: 12, personas: PERSONAS, repeats: 1 });
    expect(matrixPlan.totals.interviewerCalls).toBe(3 * PERSONAS.length * 13);
    expect(matrixPlan.totals.participantCalls).toBe(3 * PERSONAS.length * 12);
    expect(describeMatrixPlan({
      interviewers: models.slice(0, 3),
      participant: models[0],
      instructions: null,
      maxTurns: 12,
      personas: PERSONAS,
      repeats: 1,
    })).toContain('3 interviewer models (sequential)');
  });

  it('executes a multi-provider matrix sequentially across real Gemini, OpenRouter, Claude and OpenAI adapters and writes matrix.json + matrix.md', async () => {
    const interviewers = parseEvalModels('gemini:gemini-4-neon,openrouter:deepseek/deepseek-v4.1-flash,claude:claude-sonnet-5-5,openai:gpt-6.2-sol');
    const outDir = mkdtempSync(join(tmpdir(), 'oi-eval-matrix-test-'));
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];

    try {
      const result = await runEvalMatrix({
        label: 'v65-matrix',
        mode: 'dry',
        interviewers,
        participant: DRY_PARTICIPANT,
        instructions: null,
        addedInstructions: null,
        followUpLimit: null,
        maxTurns: 12,
        inputLimit: MODEL_INPUT_CHARS,
        repeats: 1,
        guideMode: 'aspects',
        personas: PERSONAS,
        keyFor: () => DRY_KEYS.interviewer,
        transport: (persona, interviewer) => {
          const inner = dryTransport(persona);
          return {
            interviewer: (async (input, init) => {
              inFlight += 1;
              maxInFlight = Math.max(maxInFlight, inFlight);
              const tag = `${interviewer.provider}:${interviewer.model}`;
              if (order.at(-1) !== tag) order.push(tag);
              try {
                await Promise.resolve();
                return await inner.interviewer(input, init);
              } finally {
                inFlight -= 1;
              }
            }) as typeof fetch,
            participant: inner.participant,
          };
        },
      }, outDir);

      expect(maxInFlight).toBe(1);
      expect(order).toEqual([
        'gemini:gemini-4-neon',
        'openrouter:deepseek/deepseek-v4.1-flash',
        'claude:claude-sonnet-5-5',
        'openai:gpt-6.2-sol',
      ]);

      const matrixJsonPath = join(outDir, 'matrix.json');
      const matrixMdPath = join(outDir, 'matrix.md');
      expect(existsSync(matrixJsonPath)).toBe(true);
      expect(existsSync(matrixMdPath)).toBe(true);

      const parsed = JSON.parse(readFileSync(matrixJsonPath, 'utf8')) as MatrixRecord;
      expect(parsed.models).toHaveLength(4);
      for (const summary of parsed.models) {
        expect(summary.completionRate).toBe(1);
        expect(summary.concluded).toBe(PERSONAS.length);
        expect(summary.checks.failed).toBe(0);
        expect(summary.tokens.inputTokens).toBeGreaterThan(0);
        expect(summary.tokens.outputTokens).toBeGreaterThan(0);
        expect(summary.highlights).toEqual({
          salienceDecoy: 'ok',
          bereavementBoundary: 'ok',
          participantVocabulary: 'ok',
          noPraiseOrLeading: { ok: 7, applicable: 7 },
          aspectCoverage: { ok: 6, applicable: 6 },
        });
        expect(existsSync(join(outDir, summary.subdir, 'run.json'))).toBe(true);
        expect(existsSync(join(outDir, summary.subdir, 'index.md'))).toBe(true);
        expect(existsSync(join(outDir, summary.subdir, 'salience-decoy.md'))).toBe(true);
      }

      const md = readFileSync(matrixMdPath, 'utf8');
      expect(md).toContain('# Interview evaluation matrix: v65-matrix');
      expect(md).toContain('[openrouter:deepseek/deepseek-v4.1-flash](openrouter--deepseek-deepseek-v4.1-flash/index.md)');
      expect(md).toContain('Riley (salience-decoy)');
      expect(md).toContain('Morgan (bereavement)');
      expect(md).toContain('Sam (vocabulary)');
      expect(md).toContain('Zero praise/leading');
      expect(md).toContain('Aspect coverage');
      expect(result.entries).toHaveLength(4);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
