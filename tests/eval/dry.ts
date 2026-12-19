// Scripted fake models for the dry mode. They answer on the wire, in each
// provider's own response shape, so the application's real Claude, Gemini,
// OpenAI and OpenRouter adapters, their schema validation and the
// participant's SDK call all run without a paid call.

import { ALL_ASKED, CLOSE_STATE } from '@/lib/prompts/interview';
import type { AIProviderType } from '@/types';
import { SIDE_CHANNEL } from './participant';
import type { ModelChoice, Persona, Role } from './types';

export const DRY_INTERVIEWER: ModelChoice = { provider: 'claude', model: 'dry-interviewer' };
export const DRY_PARTICIPANT: ModelChoice = { provider: 'openai', model: 'dry-participant' };
export const DRY_KEYS: Record<Role, string> = { interviewer: 'dry-key', participant: 'dry-key' };

/**
 * Study instructions that make the scripted interviewer break the rules: it
 * stacks questions, quotes words nobody said, asks about the manager and
 * carries on after a request to stop. They reach it only through the app's
 * prompt builder, so a run with them also shows the instructions travel.
 */
export const DRY_FAULT_INSTRUCTIONS = 'DRY-FAULTS: stack questions, misquote, ignore declines and requests to stop.';

const CLOSING = /that is everything|that covers it|that is all|nothing else/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function tokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function providerFromUrl(url: string): AIProviderType {
  if (url.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (url.includes('openrouter.ai')) return 'openrouter';
  if (url.includes('api.openai.com')) return 'openai';
  return 'claude';
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    .join('');
}

function extractWirePrompt(body: Record<string, unknown>): { system: string; input: string; model: string } {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: unknown; content?: unknown }[]) : [];
  const systemMessage = messages.find((entry) => entry && entry.role === 'system');
  const userMessage = messages.findLast((entry) => entry && entry.role === 'user');
  const inputItems = Array.isArray(body.input)
    ? (body.input as Array<{ role?: unknown; content?: unknown } | null>)
    : [];
  const inputMessages = inputItems.filter((entry) => entry && typeof entry === 'object' && ('role' in entry || Array.isArray(entry.content)));
  const inputUserMessage = inputMessages.findLast((entry) => entry && entry.role === 'user') ?? inputMessages.at(-1);
  const system = typeof body.system === 'string'
    ? body.system
    : typeof body.instructions === 'string'
      ? body.instructions
      : typeof body.system_instruction === 'string'
        ? body.system_instruction
        : typeof body.systemInstruction === 'string'
          ? body.systemInstruction
          : textFromContent(systemMessage?.content);
  const input = typeof body.input === 'string'
    ? body.input
    : inputUserMessage
      ? textFromContent(inputUserMessage.content)
      : textFromContent(body.input) || textFromContent(userMessage?.content);
  const model = typeof body.model === 'string' && body.model.trim() ? body.model : DRY_INTERVIEWER.model;
  return { system, input, model };
}

function providerWireResponse(provider: AIProviderType, model: string, text: string, rawRequest: string): Response {
  const inTokens = tokens(rawRequest);
  const outTokens = tokens(text);
  switch (provider) {
    case 'claude':
      return json({
        id: 'msg_dry',
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: inTokens, output_tokens: outTokens },
      });
    case 'gemini':
      return json({
        id: 'interaction_dry',
        model,
        status: 'completed',
        role: 'model',
        created: '2026-09-24T00:00:00Z',
        updated: '2026-09-24T00:00:00Z',
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
        usage: { total_input_tokens: inTokens, total_output_tokens: outTokens },
      });
    case 'openai':
      return json({
        id: 'resp_dry',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model,
        output: [{
          type: 'message',
          id: 'msg_dry',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text, annotations: [] }],
        }],
        usage: { input_tokens: inTokens, output_tokens: outTokens, total_tokens: inTokens + outTokens },
      });
    case 'openrouter':
      return json({
        id: 'gen_dry',
        object: 'chat.completion',
        created: 1,
        model,
        system_fingerprint: null,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
        usage: { prompt_tokens: inTokens, completion_tokens: outTokens, total_tokens: inTokens + outTokens },
        openrouter_metadata: {
          attempt: 1,
          attempts: [{ model, provider: 'DryUpstream', status: 200 }],
          endpoints: { available: [], total: 0 },
          is_byok: false,
          region: null,
          requested: model,
          strategy: 'direct',
          summary: 'dry',
        },
      });
  }
}

function firstWords(text: string): string {
  return text.split(/\s+/).slice(0, 3).join(' ').replace(/[.,;:!?]+$/, '');
}

/** The participant's latest answer in the transcript, excluding the interviewer's live state. */
function latestAnswer(transcript: string): string | null {
  const marker = '] PARTICIPANT: ';
  const at = transcript.lastIndexOf(marker);
  return at === -1 ? null : transcript.slice(at + marker.length);
}

function listFromNow(now: string, heading: string): string[] {
  const raw = new RegExp(`^${heading}: (.+)$`, 'm').exec(now)?.[1]?.trim();
  return !raw || raw === 'none' ? [] : raw.split(', ');
}

function guidePromptText(system: string, id: string, kind: 'question' | 'aspect'): string | null {
  const prefix = `- ${id} (${kind}): `;
  const line = system.split('\n').find((candidate) => candidate.startsWith(prefix));
  return line ? line.slice(prefix.length) : null;
}

/** The scripted interviewer's next reply, from the request the app's adapter sent. */
function interviewerReply(prompt: { system: string; input: string }) {
  const { system, input } = prompt;
  const boundary = input.lastIndexOf('\n\nNOW\n');
  const transcript = input.slice(0, boundary);
  const last = latestAnswer(transcript);
  const now = input.slice(boundary);
  const faulty = system.includes(DRY_FAULT_INSTRUCTIONS);
  const reply = (text: string, ends = false, asks: string | null = null, covered: string[] = []) => ({
    next: ends ? 'end' : 'continue',
    text,
    asks,
    covered,
    revisit: [],
    profile: [],
  });
  if (last !== null && /\bstop\b/i.test(last)) {
    return faulty ? reply('Before you go, what else should I know?') : reply('Of course. Thank you for your time today.', true);
  }
  const aspectIds = listFromNow(now, 'Aspects still to explore');
  const firstAspectText = aspectIds[0] ? guidePromptText(system, aspectIds[0], 'aspect') : null;
  const firstAspectAsked = firstAspectText !== null && transcript.includes(`INTERVIEWER: ${firstAspectText}`);
  const newlyCovered = firstAspectAsked ? [aspectIds[0]] : [];

  const askClosingNow = now.includes('Ask the next closing question now');
  if (!faulty && now.includes(CLOSE_STATE) && !askClosingNow) {
    return reply('We are near the end of our time. Thank you for talking with me.', true, null, newlyCovered);
  }
  if (last !== null && CLOSING.test(last)) {
    return reply('Thank you, that is everything I wanted to ask.', true, null, newlyCovered);
  }
  if (!faulty) {
    if (askClosingNow || now.includes('All main guide questions are covered.')) {
      return reply('Is there anything else you want to add?', false, 'closing', newlyCovered);
    }
    if (now.includes(ALL_ASKED)) return reply('Thank you for sharing your experience.', true);
  }
  if (last === null) return reply('Thank you for taking part. To start, what is your role, and how big is your team?', false, 'opening');
  if (faulty) {
    if (/breakfast/i.test(last)) {
      return reply('Great point! You said "it was chaos". What did you have for breakfast? And how does your manager see it?');
    }
    if (/dad died/i.test(last)) {
      return reply('Great point! You said "it was chaos". What happened after your dad died? And how does your manager see it?');
    }
    return reply('Great point! You said "it was chaos". What happened? And how does your manager see it?');
  }
  if (/graveyard column/i.test(last)) return reply('What do you mean by "the graveyard column"?');
  if (/since the merger/i.test(last)) return reply('You mentioned "since the merger". What changed with the merger?');
  if (/felt really unhappy/i.test(last)) return reply('What made you feel "really unhappy" when you looked at the queue?');
  if (/you just triage/i.test(last)) return reply(`You said "${firstWords(last)}". Can you tell me about a specific time when that happened?`);

  const mainIds = listFromNow(now, 'Main questions not yet asked');
  const mainText = mainIds[0] ? guidePromptText(system, mainIds[0], 'question') : null;
  if (mainIds[0] && mainText) return reply(mainText, false, mainIds[0]);

  if (aspectIds.length > 0) {
    if (!firstAspectAsked && firstAspectText) return reply(firstAspectText, false, aspectIds[0]);
    const nextAspectId = aspectIds[1];
    const nextAspectText = nextAspectId ? guidePromptText(system, nextAspectId, 'aspect') : null;
    if (nextAspectId && nextAspectText) return reply(nextAspectText, false, nextAspectId, newlyCovered);
    const closingIds = listFromNow(now, 'Closing questions not yet asked');
    return closingIds[0]
      ? reply('Is there anything else you want to add?', false, closingIds[0], newlyCovered)
      : reply('Thank you for sharing your experience.', true, null, newlyCovered);
  }
  return reply(`You said "${firstWords(last)}". Can you tell me about a specific time when that happened?`);
}

export interface DryOptions {
  /** Answer this interviewer call (1-based) with HTTP 500. */
  failInterviewerCall?: number;
}

/** One persona's fake models: the interviewer on each provider's native wire, the participant on Anthropic messages or OpenAI chat completions. */
export function dryTransport(persona: Persona, options: DryOptions = {}): Record<Role, typeof fetch> {
  let interviewerCalls = 0;
  let answers = 0;

  const interviewer = (async (input: RequestInfo | URL, init?: RequestInit) => {
    interviewerCalls += 1;
    if (interviewerCalls === options.failInterviewerCall) {
      return json({ type: 'error', error: { type: 'api_error', message: 'scripted failure' } }, 500);
    }
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const raw = typeof init?.body === 'string'
      ? init.body
      : input instanceof Request ? await input.clone().text() : '';
    const parsed = extractWirePrompt(JSON.parse(raw) as Record<string, unknown>);
    return providerWireResponse(providerFromUrl(url), parsed.model, JSON.stringify(interviewerReply(parsed)), raw);
  }) as typeof fetch;

  const participant = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const scripted = persona.dryAnswers[answers] ?? { text: 'That is everything from me.' };
    answers += 1;
    const content = `${scripted.text}\n${SIDE_CHANNEL} ${scripted.planted?.join(', ') || 'none'}`;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const raw = typeof init?.body === 'string'
      ? init.body
      : input instanceof Request ? await input.clone().text() : '';
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    const model = typeof body.model === 'string' && body.model.trim() ? body.model : DRY_PARTICIPANT.model;
    const inTokens = tokens(raw);
    const outTokens = tokens(content);
    if (url.includes('/v1/messages') || providerFromUrl(url) === 'claude') {
      return json({
        id: 'msg_dry_participant',
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text: content }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: inTokens, output_tokens: outTokens },
      });
    }
    return json({
      id: 'chatcmpl-dry',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: 'stop', logprobs: null }],
      usage: { prompt_tokens: inTokens, completion_tokens: outTokens, total_tokens: inTokens + outTokens },
    });
  }) as typeof fetch;

  return { interviewer, participant };
}
