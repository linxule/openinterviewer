// @vitest-environment node

// One interviewer turn through each real adapter and SDK, on the AI Gateway
// route, with only global fetch answered by the synthetic provider: where the
// prompt lands in each dialect, the reply schema each provider is sent, and
// what a reply's execution records when the response names no model.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interviewerTurn } from '@/lib/ai';
import { ALL_ASKED, buildInterviewerPrompt, type InterviewerInput } from '@/lib/prompts/interview';
import { providerFor } from '@/lib/providers';
import { claudeOutputSchema } from '@/lib/providers/claude';
import { toGeminiResponseSchema } from '@/lib/providers/gemini';
import type { ProviderRoute } from '@/lib/providers/endpoint';
import { interviewerReplySchema } from '@/lib/providerSchemas';
import { RELEASE } from '@/lib/release';
import type { Turn } from '@/lib/conversation/types';
import type { ModelChoice } from '@/lib/protocol/types';
import type { AIProviderType } from '@/types';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody, type SyntheticServed } from '../fixtures/syntheticProvider';

const ROUTE: ProviderRoute = {
  accountId: '0123456789abcdef0123456789abcdef',
  gatewayId: 'oi-turn-test',
  token: 'synthetic-ai-gateway-run-token-0123456789',
};
const KEYS = {
  anthropicApiKey: 'sk-ant-synthetic',
  openaiApiKey: 'sk-synthetic',
  geminiApiKey: 'synthetic-gemini-key',
  openrouterApiKey: 'sk-or-synthetic',
  route: ROUTE,
};

const turns: Turn[] = [
  { seq: 1, at: 1, role: 'interviewer', text: 'Parlez-moi de votre travail.', covered: [], revisit: [], profile: [], concludes: false, execution: { release: 'r', model: 'm', routedProvider: null } },
  { seq: 2, at: 2, role: 'participant', text: 'Je suis enseignante, dans une équipe de quatre.', messageId: 'a1' },
];
const input: InterviewerInput = { protocol: makeProtocol(), language: 'fr', turns, minutesSinceConsent: 3 };
const prompt = buildInterviewerPrompt(input);
const REPLY = interviewerReplyText('Quand avez-vous dû laisser quelque chose de côté ?', { covered: ['opening'] });

let bodies: Array<Record<string, unknown>> = [];
let served: SyntheticServed = { model: 'served-model-001' };
let replyText = REPLY;
/** When set, the synthetic model answers from the prompt it was sent instead of with `replyText`. */
let respond: ((input: string) => string) | null = null;

beforeEach(() => {
  bodies = [];
  served = { model: 'served-model-001' };
  replyText = REPLY;
  respond = null;
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    const body = JSON.parse(await request.text());
    bodies.push(body);
    const text = respond ? respond((body.messages as Array<{ content: string }>).at(-1)!.content) : replyText;
    return Response.json(syntheticBody(gatewayProviderOf(request.url), text, served));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function turn(choice: ModelChoice) {
  return interviewerTurn(providerFor(choice, KEYS), input);
}

/** Where each dialect carries the system prompt, the conversation and the reply schema. */
function onTheWire(provider: AIProviderType, body: Record<string, unknown>) {
  const at = (path: string) => path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], body);
  switch (provider) {
    case 'claude':
      return { system: body.system, input: body.messages, schema: at('output_config.format.schema') };
    case 'openai':
      return { system: body.instructions, input: body.input, schema: at('text.format.schema') };
    case 'gemini':
      return { system: body.system_instruction, input: body.input, schema: at('response_format.schema') };
    case 'openrouter':
      return { system: undefined, input: body.messages, schema: at('response_format.json_schema.schema') };
  }
}

describe('an interviewer turn in each dialect', () => {
  it.each<[string, ModelChoice, object]>([
    ['Claude', { provider: 'claude', model: 'claude-sonnet-5-5' }, claudeOutputSchema(interviewerReplySchema)],
    ['OpenAI', { provider: 'openai', model: 'gpt-6.2-sol' }, interviewerReplySchema],
    ['Gemini', { provider: 'gemini', model: 'gemini-4-carbon' }, toGeminiResponseSchema(interviewerReplySchema)],
    ['OpenRouter to Google', { provider: 'openrouter', model: 'google/gemini-4-carbon' }, toGeminiResponseSchema(interviewerReplySchema)],
    ['OpenRouter to Anthropic', { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }, claudeOutputSchema(interviewerReplySchema)],
    ['OpenRouter to OpenAI', { provider: 'openrouter', model: 'openai/gpt-6.2-sol' }, interviewerReplySchema],
  ])('%s: one request with the prompt and the reply schema in its dialect', async (_name, choice, schema) => {
    const result = await turn(choice);

    expect(bodies).toHaveLength(1);
    const wire = onTheWire(choice.provider, bodies[0]);
    expect(wire.schema).toEqual(schema);
    if (choice.provider === 'openrouter') {
      expect(wire.input).toEqual([{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.input }]);
    } else if (choice.provider === 'claude') {
      expect(wire).toMatchObject({ system: prompt.system, input: [{ role: 'user', content: prompt.input }] });
    } else {
      expect(wire).toMatchObject({ system: prompt.system, input: prompt.input });
    }
    expect(result.value).toEqual({
      text: 'Quand avez-vous dû laisser quelque chose de côté ?',
      covered: ['opening'],
      revisit: [],
      profile: [],
      concludes: false,
    });
  });
});

describe('what a turn records about the model that made it', () => {
  it.each<ModelChoice>([
    { provider: 'claude', model: 'claude-sonnet-5-5' },
    { provider: 'openai', model: 'gpt-6.2-sol' },
    { provider: 'gemini', model: 'gemini-4-carbon' },
    { provider: 'openrouter', model: 'openai/gpt-6.2-sol' },
  ])('$provider: the served model and route as the response names them', async (choice) => {
    served = { model: 'served-model-001', upstream: 'Azure' };

    const { execution } = await turn(choice);

    expect(execution).toEqual({
      release: RELEASE,
      model: 'served-model-001',
      routedProvider: choice.provider === 'openrouter' ? 'Azure' : null,
    });
  });

  it.each<ModelChoice>([
    { provider: 'claude', model: 'claude-sonnet-5-5' },
    { provider: 'openai', model: 'gpt-6.2-sol' },
    { provider: 'gemini', model: 'gemini-4-carbon' },
  ])('$provider: a response that names no model keeps the reply, with model null', async (choice) => {
    served = { model: null };

    const { value, execution } = await turn(choice);

    expect(value.text).toBe('Quand avez-vous dû laisser quelque chose de côté ?');
    expect(execution).toEqual({ release: RELEASE, model: null, routedProvider: null });
  });

  // The OpenRouter SDK refuses a response without `model` before the adapter sees it.
  it('openrouter: a response that does not identify the upstream provider keeps the reply, with routedProvider null', async () => {
    served = { model: 'openai/gpt-6.2-sol-2026-09-01', upstream: null };

    const { execution } = await turn({ provider: 'openrouter', model: 'openai/gpt-6.2-sol' });

    expect(execution).toEqual({ release: RELEASE, model: 'openai/gpt-6.2-sol-2026-09-01', routedProvider: null });
  });

  it('a reply that breaks the format is an invalid response, after one request', async () => {
    replyText = JSON.stringify({ message: 'Hello', covered: [], revisit: [0], profile: [], farewell: null });

    await expect(turn({ provider: 'openai', model: 'gpt-6.2-sol' })).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(bodies).toHaveLength(1);
  });
});

describe('how a turn ends the interview', () => {
  const CHOICE: ModelChoice = { provider: 'claude', model: 'claude-sonnet-5-5' };
  const LAST_QUESTION = "Is there anything else you'd like to add?";
  const FAREWELL = 'Thank you for talking with me. Goodbye.';

  it('a farewell with no message ends it, and the farewell is what the participant reads', async () => {
    replyText = interviewerReplyText(null, { farewell: FAREWELL });

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: FAREWELL, concludes: true });
  });

  it('a message only, even one that sounds final, never ends it: the participant can answer it', async () => {
    replyText = interviewerReplyText(LAST_QUESTION);

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: LAST_QUESTION, concludes: false });
  });

  it('a reply with both, while a closing item has not been asked, sends the message and records the closing items as covered', async () => {
    replyText = interviewerReplyText(LAST_QUESTION, { farewell: FAREWELL, covered: ['set-aside'] });

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: LAST_QUESTION, covered: ['set-aside', 'closing'], concludes: false });
  });

  it('a reply with both, once every closing item is covered, ends on the farewell', async () => {
    const asked: Turn = { seq: 3, at: 3, role: 'interviewer', text: LAST_QUESTION, covered: ['closing'], revisit: [], profile: [], concludes: false, execution: { release: 'r', model: 'm', routedProvider: null } };
    const answered: Turn = { seq: 4, at: 4, role: 'participant', text: 'One more thing: the rota.', messageId: 'a2' };
    replyText = interviewerReplyText(LAST_QUESTION, { farewell: FAREWELL });

    const { value } = await interviewerTurn(providerFor(CHOICE, KEYS), { ...input, turns: [...turns, asked, answered] });

    expect(value).toMatchObject({ text: FAREWELL, concludes: true });
  });

  it('a reply with both, in a guide with no closing item, ends on the farewell', async () => {
    const protocol = makeProtocol();
    replyText = interviewerReplyText(LAST_QUESTION, { farewell: FAREWELL });

    const { value } = await interviewerTurn(providerFor(CHOICE, KEYS), {
      ...input,
      protocol: { ...protocol, guide: protocol.guide.filter((item) => item.kind !== 'closing') },
    });

    expect(value).toMatchObject({ text: FAREWELL, concludes: true });
  });

  it('a model that writes both on every turn and never marks anything covered still ends the interview, asking its last question once', async () => {
    replyText = interviewerReplyText(LAST_QUESTION, { farewell: FAREWELL });
    const session: Turn[] = [];
    const execution = { release: 'r', model: 'm', routedProvider: null };

    for (let i = 0; i < 20; i += 1) {
      const { value } = await interviewerTurn(providerFor(CHOICE, KEYS), { ...input, turns: session });
      session.push({ seq: session.length + 1, at: session.length, role: 'interviewer', ...value, execution });
      if (value.concludes) break;
      session.push({ seq: session.length + 1, at: session.length, role: 'participant', text: 'And another thing.', messageId: `m${i}` });
    }

    const interviewer = session.filter((t) => t.role === 'interviewer');
    expect(interviewer.at(-1)).toMatchObject({ text: FAREWELL, concludes: true });
    expect(interviewer.filter((t) => t.text === LAST_QUESTION)).toHaveLength(1);
  });

  it('the guide item a message asks is recorded on that turn, so it is no longer outstanding', async () => {
    replyText = interviewerReplyText(LAST_QUESTION, { asks: 'closing' });

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: LAST_QUESTION, covered: ['closing'], concludes: false });
  });

  it('a model that asks what the state lists and never marks anything covered asks each guide item once, then is told nothing is outstanding', async () => {
    const protocol = makeProtocol();
    const prompts: string[] = [];
    respond = (prompt) => {
      prompts.push(prompt);
      const next = /^\[([^\]]+)\] not asked$/m.exec(prompt)?.[1];
      return next ? interviewerReplyText(`Question for ${next}?`, { asks: next }) : interviewerReplyText(null, { farewell: FAREWELL });
    };
    const session: Turn[] = [];
    const execution = { release: 'r', model: 'm', routedProvider: null };

    for (let i = 0; i < 20; i += 1) {
      const { value } = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol, language: 'en', turns: session, minutesSinceConsent: i });
      session.push({ seq: session.length + 1, at: session.length, role: 'interviewer', ...value, execution });
      if (value.concludes) break;
      session.push({ seq: session.length + 1, at: session.length, role: 'participant', text: 'No, nothing more.', messageId: `m${i}` });
    }

    const asked = session.filter((t) => t.role === 'interviewer' && !t.concludes).map((t) => t.text);
    expect(asked).toEqual(['Question for opening?', 'Question for set-aside?', 'Question for closing?']);
    expect(session.at(-1)).toMatchObject({ text: FAREWELL, concludes: true });
    expect(prompts.at(-1)).toContain(`[closing] asked or answered by turn 5\n${ALL_ASKED}`);
  });

  it.each([
    ['neither', null, null],
    ['only blanks', '', ' '],
  ])('a reply with %s is an invalid response', async (_name, message, farewell) => {
    replyText = interviewerReplyText(message, { farewell });

    await expect(turn(CHOICE)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});
