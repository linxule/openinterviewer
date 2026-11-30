// What each provider request carried, read on the wire. The interviewer's
// adapter is the application's own, so the harness cannot see its request
// except here: this is where "no answer lost or altered" and "one call per
// turn" are observed rather than assumed.

import type { CallRecord, Role } from './types';

type Fetch = typeof fetch;

/** Members of a request body that carry the system prompt, in any provider's dialect. */
const SYSTEM_KEYS = new Set(['system', 'instructions', 'system_instruction', 'systemInstruction']);

function strings(value: unknown, out: string[]): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, out);
  return out;
}

/**
 * The text of a request body outside its system prompt, in body order. The
 * system prompt is excluded because it can repeat the participant's words
 * (the profile's background context), which would hide a loss from the
 * conversation itself.
 */
export function conversationText(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (SYSTEM_KEYS.has(key)) continue;
    rest[key] = key === 'messages' && Array.isArray(value)
      ? value.filter((message) => !(message && typeof message === 'object' && (message as { role?: unknown }).role === 'system'))
      : value;
  }
  return strings(rest, []).join('\n');
}

/** Indexes of the answers not found verbatim, in order, in the conversation text. */
export function missingAnswers(text: string, answers: readonly string[]): number[] {
  const missing: number[] = [];
  let from = 0;
  answers.forEach((answer, index) => {
    const at = text.indexOf(answer, from);
    if (at === -1) missing.push(index);
    else from = at + answer.length;
  });
  return missing;
}

const INPUT_TOKEN_KEYS = ['input_tokens', 'prompt_tokens', 'total_input_tokens', 'promptTokenCount', 'inputTokens', 'promptTokens'];
const OUTPUT_TOKEN_KEYS = ['output_tokens', 'completion_tokens', 'total_output_tokens', 'candidatesTokenCount', 'outputTokens', 'completionTokens'];

function firstNumber(source: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) if (typeof source[key] === 'number') return source[key] as number;
  return null;
}

/** Token counts from a provider's usage member, whichever dialect it is in. */
export function usageOf(body: unknown): { input: number | null; output: number | null } {
  const usage = body && typeof body === 'object'
    ? ((body as Record<string, unknown>).usage ?? (body as Record<string, unknown>).usageMetadata)
    : null;
  if (!usage || typeof usage !== 'object') return { input: null, output: null };
  const record = usage as Record<string, unknown>;
  return { input: firstNumber(record, INPUT_TOKEN_KEYS), output: firstNumber(record, OUTPUT_TOKEN_KEYS) };
}

async function requestBody(input: RequestInfo | URL, init?: RequestInit): Promise<unknown> {
  try {
    const raw = typeof init?.body === 'string'
      ? init.body
      : input instanceof Request ? await input.clone().text() : null;
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

async function responseBody(response: Response): Promise<unknown> {
  if (!(response.headers.get('content-type') ?? '').includes('json')) return null;
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

export interface Wire {
  /** Installed as globalThis.fetch while a conversation runs: the adapters call it at request time. */
  interviewerFetch: Fetch;
  participantFetch: Fetch;
  calls: CallRecord[];
  /** The participant's answers so far, which the next interviewer request must carry. */
  expectAnswers(answers: readonly string[]): void;
}

/**
 * Record every request each role makes through `inner`. `hidden` holds text
 * the interviewer must never receive (the private account, the side channel).
 */
export function recordingWire(inner: Record<Role, Fetch>, hidden: readonly string[]): Wire {
  const calls: CallRecord[] = [];
  let expected: readonly string[] = [];

  const recorder = (role: Role): Fetch => (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = role === 'interviewer' ? await requestBody(input, init) : null;
    const call: CallRecord = { role, status: null, inputTokens: null, outputTokens: null };
    if (role === 'interviewer') {
      call.answers = body === null ? null : { expected: expected.length, missing: missingAnswers(conversationText(body), expected) };
      const all = body === null ? '' : strings(body, []).join('\n');
      call.leaked = hidden.some((text) => all.includes(text));
    }
    calls.push(call);
    const response = await inner[role](input, init);
    call.status = response.status;
    const usage = usageOf(await responseBody(response));
    call.inputTokens = usage.input;
    call.outputTokens = usage.output;
    return response;
  }) as Fetch;

  return {
    interviewerFetch: recorder('interviewer'),
    participantFetch: recorder('participant'),
    calls,
    expectAnswers(answers) {
      expected = [...answers];
    },
  };
}
