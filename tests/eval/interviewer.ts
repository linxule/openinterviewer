// The interviewer under test: the application's own turn call
// (`interviewerTurn` in src/lib/ai.ts) with the turns a session stores, the
// opening included. This is the one file to change when the turn seam changes.

import { interviewerTurn, type AIProvider, type InterviewerReply } from '@/lib/ai';
import type { Turn } from '@/lib/conversation/types';
import { renderTurns, type InterviewerInput } from '@/lib/prompts/interview';
import type { Protocol } from '@/lib/protocol/types';
import { ClaudeProvider, GeminiProvider, OpenAIProvider, OpenRouterProvider } from '@/lib/providers';
import type { ProviderEndpoint } from '@/lib/providers/endpoint';
import type { AIProviderType } from '@/types';
import { directEndpoint } from '../unit/directEndpoint';
import type { ModelChoice } from './types';

const ADAPTERS: Record<AIProviderType, new (model: string, apiKey: string, endpoint: ProviderEndpoint) => AIProvider> = {
  gemini: GeminiProvider,
  claude: ClaudeProvider,
  openai: OpenAIProvider,
  openrouter: OpenRouterProvider,
};

export const KEY_ENV: Record<AIProviderType, string> = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

/** The study's adapter on the provider's own API, as the paid smoke builds it; never a gateway. */
export function interviewerAdapter(choice: ModelChoice, apiKey: string): AIProvider {
  return new ADAPTERS[choice.provider](choice.model, apiKey, directEndpoint(choice.provider));
}

/** The turns the object stores for one session, a minute apart, in the protocol's first language. */
export class InterviewState {
  readonly turns: Turn[] = [];

  constructor(
    readonly protocol: Protocol,
    private readonly clock: number,
    private readonly setup: { maxTurns: number; inputLimit?: number },
  ) {}

  /** What the object hands the Worker for the next turn. */
  input(): InterviewerInput {
    return {
      protocol: this.protocol,
      language: this.protocol.languages[0],
      turns: this.turns,
      minutesSinceConsent: this.turns.length,
      inputLimit: this.setup.inputLimit,
      turnBudget: this.setup.maxTurns,
    };
  }

  answer(text: string): void {
    this.turns.push({ seq: this.turns.length + 1, at: this.at(), role: 'participant', text, messageId: `m${this.turns.length + 1}` });
  }

  reply(reply: InterviewerReply, execution: Extract<Turn, { role: 'interviewer' }>['execution']): void {
    this.turns.push({ seq: this.turns.length + 1, at: this.at(), role: 'interviewer', ...reply, execution });
  }

  private at(): number {
    return this.clock + this.turns.length * 60_000;
  }
}

/** The reply as stored, and the guide item its message asked, as the model said. */
export type ReplyRecord = InterviewerReply & { asks: string | null };

async function nextTurn(adapter: AIProvider, state: InterviewState): Promise<ReplyRecord> {
  const { value, execution, asks } = await interviewerTurn(adapter, state.input());
  state.reply(value, execution);
  return { ...value, asks };
}

/** The opening: a turn with no turns before it. */
export function greet(adapter: AIProvider, state: InterviewState): Promise<ReplyRecord> {
  return nextTurn(adapter, state);
}

/** One turn: the participant's answer, then the interviewer's reply to it. */
export function answerTurn(adapter: AIProvider, state: InterviewState, answer: string): Promise<ReplyRecord> {
  state.answer(answer);
  return nextTurn(adapter, state);
}

/** Whether the product would refuse this answer as past the conversation's length limit (`input-full`): it stores it and offers only Finish. */
export function pastInputLimit(state: InterviewState, answer: string, limit: number): boolean {
  return renderTurns([...state.turns, { seq: state.turns.length + 1, role: 'participant', text: answer }]).length > limit;
}
