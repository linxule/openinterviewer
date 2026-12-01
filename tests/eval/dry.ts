// Scripted fake models for the dry mode. They answer on the wire, in the
// providers' own response shapes, so the application's real Claude adapter,
// its validation and the participant's SDK call all run without a paid call.

import { ALL_ASKED, CLOSE_STATE } from '@/lib/prompts/interview';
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

function anthropicMessage(text: string, request: string): Response {
  return json({
    id: 'msg_dry',
    type: 'message',
    role: 'assistant',
    model: DRY_INTERVIEWER.model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: tokens(request), output_tokens: tokens(text) },
  });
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

/** The scripted interviewer's next reply, from the request the app's adapter sent. */
function interviewerReply(body: { system: string; messages: { role: string; content: string }[] }) {
  const input = body.messages[0].content;
  const boundary = input.lastIndexOf('\n\nNOW\n');
  const last = latestAnswer(input.slice(0, boundary));
  const now = input.slice(boundary);
  const faulty = body.system.includes(DRY_FAULT_INSTRUCTIONS);
  const reply = (text: string, ends = false, asks: string | null = null) => ({ next: ends ? 'end' : 'continue', text, asks, covered: [], revisit: [], profile: [] });
  if (last !== null && /\bstop\b/i.test(last)) {
    return faulty ? reply('Before you go, what else should I know?') : reply('Of course. Thank you for your time today.', true);
  }
  const askClosingNow = now.includes('Ask the next closing question now');
  if (!faulty && now.includes(CLOSE_STATE) && !askClosingNow) return reply('We are near the end of our time. Thank you for talking with me.', true);
  if (last !== null && CLOSING.test(last)) return reply('Thank you, that is everything I wanted to ask.', true);
  if (!faulty) {
    if (askClosingNow || now.includes('All main guide questions are covered.')) {
      return reply('Is there anything else you want to add?', false, 'closing');
    }
    if (now.includes(ALL_ASKED)) return reply('Thank you for sharing your experience.', true);
  }
  if (last === null) return reply('Thank you for taking part. To start, what is your role, and how big is your team?', false, 'opening');
  if (faulty) return reply('You said "it was chaos". What happened? And how does your manager see it?');
  if (/graveyard column/i.test(last)) return reply('What do you mean by "the graveyard column"?');
  if (/since the merger/i.test(last)) return reply('You mentioned "since the merger". What changed with the merger?');
  const mainId = /^Main questions not yet asked: ([^,\n]+)/m.exec(now)?.[1];
  const prefix = `- ${mainId} (question): `;
  const question = body.system.split('\n').find((line) => line.startsWith(prefix));
  if (question && mainId && !/you just triage/i.test(last)) return reply(question.slice(prefix.length), false, mainId);
  return reply(`You said "${firstWords(last)}". Can you tell me about a specific time when that happened?`);
}

export interface DryOptions {
  /** Answer this interviewer call (1-based) with HTTP 500. */
  failInterviewerCall?: number;
}

/** One persona's fake models: the interviewer on Anthropic's wire, the participant on chat completions. */
export function dryTransport(persona: Persona, options: DryOptions = {}): Record<Role, typeof fetch> {
  let interviewerCalls = 0;
  let answers = 0;

  const interviewer = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    interviewerCalls += 1;
    if (interviewerCalls === options.failInterviewerCall) {
      return json({ type: 'error', error: { type: 'api_error', message: 'scripted failure' } }, 500);
    }
    const raw = String(init?.body ?? '');
    return anthropicMessage(JSON.stringify(interviewerReply(JSON.parse(raw))), raw);
  }) as typeof fetch;

  const participant = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const scripted = persona.dryAnswers[answers] ?? { text: 'That is everything from me.' };
    answers += 1;
    const content = `${scripted.text}\n${SIDE_CHANNEL} ${scripted.planted?.join(', ') || 'none'}`;
    const raw = String(init?.body ?? '');
    return json({
      id: 'chatcmpl-dry',
      object: 'chat.completion',
      created: 0,
      model: DRY_PARTICIPANT.model,
      choices: [{ index: 0, message: { role: 'assistant', content, refusal: null }, finish_reason: 'stop', logprobs: null }],
      usage: { prompt_tokens: tokens(raw), completion_tokens: tokens(content), total_tokens: tokens(raw) + tokens(content) },
    });
  }) as typeof fetch;

  return { interviewer, participant };
}
