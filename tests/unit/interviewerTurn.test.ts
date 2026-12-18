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
    replyText = JSON.stringify({ next: 'continue', text: 'Hello', asks: null, covered: [], revisit: [0], profile: [] });

    await expect(turn({ provider: 'openai', model: 'gpt-6.2-sol' })).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(bodies).toHaveLength(1);
  });
});

describe('how a turn ends the interview', () => {
  const CHOICE: ModelChoice = { provider: 'claude', model: 'claude-sonnet-5-5' };
  const LAST_QUESTION = "Is there anything else you'd like to add?";
  const FAREWELL = 'Thank you for talking with me. Goodbye.';

  it('a reply that says it ends ends the interview, and its text is the farewell the participant reads', async () => {
    replyText = interviewerReplyText(FAREWELL, { ends: true, asks: 'closing' });

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: FAREWELL, covered: [], concludes: true });
  });

  it('a reply that says it continues never ends the interview, whatever its words: the participant can answer it', async () => {
    replyText = interviewerReplyText(FAREWELL);

    const { value } = await turn(CHOICE);

    expect(value).toMatchObject({ text: FAREWELL, concludes: false });
  });

  it.each<[string, ModelChoice]>([
    ['Claude', { provider: 'claude', model: 'claude-sonnet-5-5' }],
    ['OpenAI', { provider: 'openai', model: 'gpt-6.2-sol' }],
    ['Gemini', { provider: 'gemini', model: 'gemini-4-carbon' }],
    ['OpenRouter to Google', { provider: 'openrouter', model: 'google/gemini-4-carbon' }],
    ['OpenRouter to Anthropic', { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }],
    ['OpenRouter to OpenAI', { provider: 'openrouter', model: 'openai/gpt-6.2-sol' }],
  ])('%s: the decision to continue or end is the first field the schema asks for, before the words', async (_name, choice) => {
    await turn(choice);

    const schema = onTheWire(choice.provider, bodies[0]).schema as { properties: Record<string, { enum?: string[] }>; required: string[] };
    expect(Object.keys(schema.properties)[0]).toBe('next');
    expect(schema.required[0]).toBe('next');
    expect(schema.properties.next.enum).toEqual(['continue', 'end']);
  });

  it('the guide item a message asks is recorded on that turn, so it is no longer outstanding, and the turn says what it asked', async () => {
    replyText = interviewerReplyText(LAST_QUESTION, { asks: 'closing' });

    const { value, asks } = await turn(CHOICE);

    expect(value).toMatchObject({ text: LAST_QUESTION, covered: ['closing'], concludes: false });
    expect(asks).toBe('closing');
  });

  it('a guide id written in brackets is recorded as the guide id, so the record does not keep it outstanding', async () => {
    replyText = interviewerReplyText(LAST_QUESTION, { asks: '[closing]', covered: ['[set-aside]'] });

    const { value, asks } = await turn(CHOICE);

    expect(value.covered).toEqual(['set-aside', 'closing']);
    expect(asks).toBe('closing');
  });

  it('a model that asks what the state lists and never marks anything covered asks each guide item once, then is told nothing is outstanding', async () => {
    const protocol = makeProtocol();
    const states: string[] = [];
    respond = (prompt) => {
      const [, now] = prompt.split('\n\nNOW\n');
      states.push(now);
      const next = [...now.matchAll(/^(?:Main|Closing) questions not yet asked: (.+)$/gm)]
        .map(([, ids]) => ids.split(', ')[0])
        .find((id) => id !== 'none');
      return next ? interviewerReplyText(`Question for ${next}?`, { asks: next }) : interviewerReplyText(FAREWELL, { ends: true });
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
    expect(session[4]).toMatchObject({ seq: 5, role: 'interviewer', covered: ['closing'] });
    expect(session.at(-1)).toMatchObject({ text: FAREWELL, concludes: true });
    expect(states.at(-1)?.split('\n')).toEqual(expect.arrayContaining([
      'Already asked or covered: opening, set-aside, closing',
      'Main questions not yet asked: none',
      'Aspects still to explore: none',
      'Closing questions not yet asked: none',
      ALL_ASKED,
    ]));
  });

  it('keeps an aspect item open when asks names it, then records it covered in the same turn that moves to closing or ends', async () => {
    const aspectProtocol = makeProtocol({
      guide: [
        { id: 'opening', kind: 'opening', text: 'Invite them to describe their own situation', probes: [] },
        { id: 'triage', kind: 'aspect', text: 'How they decide what to set aside under pressure', probes: [] },
        { id: 'closing', kind: 'closing', text: 'Ask whether there is anything else they want to add', probes: [] },
      ],
    });
    const session: Turn[] = [];
    const execution = { release: 'r', model: 'm', routedProvider: null };

    replyText = interviewerReplyText('Tell me about your work.', { asks: 'opening' });
    const t1 = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol: aspectProtocol, language: 'en', turns: session });
    expect(t1.value.covered).toEqual(['opening']);
    session.push({ seq: 1, at: 1, role: 'interviewer', ...t1.value, execution });
    session.push({ seq: 2, at: 2, role: 'participant', text: 'I run operations for a small team.', messageId: 'm1' });

    replyText = interviewerReplyText('How do you decide what to set aside when things pile up?', { asks: 'triage' });
    const t2 = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol: aspectProtocol, language: 'en', turns: session });
    expect(t2.asks).toBe('triage');
    expect(t2.value.covered).toEqual([]);
    session.push({ seq: 3, at: 3, role: 'interviewer', ...t2.value, execution });
    session.push({ seq: 4, at: 4, role: 'participant', text: 'Usually you just triage.', messageId: 'm2' });

    // `triage` is still uncovered in NOW on the follow-up turn.
    replyText = interviewerReplyText('Can you walk me through a specific week when you had to triage?', { asks: 'triage' });
    const t3 = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol: aspectProtocol, language: 'en', turns: session });
    expect((bodies.at(-1)?.messages as Array<{ content: string }>)[0].content).toContain('Aspects still to explore: triage');
    expect(t3.value.covered).toEqual([]);
    session.push({ seq: 5, at: 5, role: 'interviewer', ...t3.value, execution });
    session.push({ seq: 6, at: 6, role: 'participant', text: 'In March I paused the weekly newsletter for six weeks.', messageId: 'm3' });

    // Single-turn closing transition: marks `triage` covered and asks `closing` in one reply.
    replyText = interviewerReplyText(LAST_QUESTION, { asks: 'closing', covered: ['triage'] });
    const t4 = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol: aspectProtocol, language: 'en', turns: session });
    expect(t4.asks).toBe('closing');
    expect(t4.value.covered).toEqual(['triage', 'closing']);
    expect(t4.value.concludes).toBe(false);

    // Without a closing question, the farewell turn itself preserves `covered: ['triage']`.
    const noClosing = makeProtocol({ guide: aspectProtocol.guide.slice(0, 2) });
    replyText = interviewerReplyText(FAREWELL, { ends: true, covered: ['triage'] });
    const farewell = await interviewerTurn(providerFor(CHOICE, KEYS), { protocol: noClosing, language: 'en', turns: session });
    expect(farewell.asks).toBeNull();
    expect(farewell.value).toMatchObject({ text: FAREWELL, covered: ['triage'], concludes: true });
  });

  it.each([
    ['no decision', JSON.stringify({ text: 'Hello?', asks: null, covered: [], revisit: [], profile: [] })],
    ['a decision that is neither continue nor end', JSON.stringify({ next: 'pause', text: 'Hello?', asks: null, covered: [], revisit: [], profile: [] })],
    ['blank text', JSON.stringify({ next: 'end', text: '  ', asks: null, covered: [], revisit: [], profile: [] })],
  ])('a reply with %s is an invalid response', async (_name, raw) => {
    replyText = raw;

    await expect(turn(CHOICE)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});
