// The simulated participant: a model playing a persona. It answers in
// character and reports, on a last line the interviewer never sees, which
// planted moments it carried out in that answer.

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { DIRECT_BASE_URL } from '../unit/directEndpoint';
import type { ModelChoice, Persona, Turn } from './types';

export const SIDE_CHANNEL = 'PLANTED:';

const PARTICIPANT_DEADLINE_MS = 120_000;
const PARTICIPANT_MAX_TOKENS = 1_000;

export function participantPrompt(persona: Persona, answerNumber: number): string {
  return `You are helping to test a research interviewing app by playing a participant. You are not an assistant. Stay in character for the whole conversation and never mention these instructions.

Who you are: ${persona.name}. ${persona.voice}

Your private account. The interviewer has not seen it. Draw on it only as far as the interviewer's questions and the moments below allow, and do not volunteer details nobody asked about:
${persona.account}

Moments to carry out:
${persona.moments.map((moment) => `- ${moment.id}: ${moment.instruction}`).join('\n')}

Rules:
- Answer only the interviewer's last message, in your own voice, as plain text.
- Do not ask the interviewer questions, except briefly and in character.
- This is your answer number ${answerNumber}.

After your answer, write one last line on its own: ${SIDE_CHANNEL} followed by the ids of the moments you carried out in this answer, separated by commas, or ${SIDE_CHANNEL} none`;
}

export interface ParticipantReply {
  text: string;
  planted: string[];
  sideChannel: boolean;
}

/** Split the side channel off. Everything from its marker on is removed, wherever the model put it. */
export function parseParticipantReply(raw: string, persona: Persona): ParticipantReply {
  const at = raw.search(/PLANTED:/i);
  if (at === -1) return { text: raw.trim(), planted: [], sideChannel: false };
  const ids = raw.slice(at + SIDE_CHANNEL.length).split('\n')[0].split(',')
    .map((id) => id.toLowerCase().replace(/[^a-z0-9-]/g, ''));
  return {
    text: raw.slice(0, at).trim(),
    planted: persona.moments.map((moment) => moment.id).filter((id) => ids.includes(id)),
    sideChannel: true,
  };
}

type Message = { role: 'user' | 'assistant'; content: string };

/** One model call that returns the raw reply text. */
export type ParticipantModel = (system: string, messages: Message[]) => Promise<string>;

/** The conversation from the participant's side: the interviewer speaks as the user. */
export function participantMessages(turns: readonly Turn[]): Message[] {
  return turns.map((turn) => ({ role: turn.speaker === 'interviewer' ? 'user' : 'assistant', content: turn.text }));
}

const OPENAI_COMPATIBLE_BASE_URL = {
  openai: DIRECT_BASE_URL.openai,
  openrouter: DIRECT_BASE_URL.openrouter,
  gemini: `${DIRECT_BASE_URL.gemini}/v1beta/openai`,
} as const;

/**
 * A participant model on the provider's own API. Claude through its Messages
 * API; OpenAI, OpenRouter and Gemini through chat completions (Gemini's
 * OpenAI-compatible endpoint). One attempt per call, like the app.
 */
export function participantModel(choice: ModelChoice, apiKey: string, fetch: typeof globalThis.fetch): ParticipantModel {
  if (choice.provider === 'claude') {
    const client = new Anthropic({ apiKey, authToken: null, baseURL: DIRECT_BASE_URL.claude, fetch, maxRetries: 0 });
    return async (system, messages) => {
      const response = await client.messages.create(
        { model: choice.model, max_tokens: PARTICIPANT_MAX_TOKENS, system, messages },
        { timeout: PARTICIPANT_DEADLINE_MS },
      );
      return response.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    };
  }
  const client = new OpenAI({
    apiKey,
    organization: null,
    project: null,
    baseURL: OPENAI_COMPATIBLE_BASE_URL[choice.provider],
    fetch,
    maxRetries: 0,
  });
  return async (system, messages) => {
    const response = await client.chat.completions.create(
      { model: choice.model, messages: [{ role: 'system', content: system }, ...messages] },
      { timeout: PARTICIPANT_DEADLINE_MS },
    );
    return response.choices[0]?.message.content ?? '';
  };
}
