// "Try it": one practice interviewer turn from the editor's unsaved draft,
// through the researcher route that validates the draft, builds the prompt
// with the participant path's functions and stores nothing (section 3.2).
// The browser holds the practice conversation and sends it with each turn.
// A question spoken by the voice service is one call to the speak route, and
// its audio is kept nowhere but the page that plays it.

import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { Turn } from '@/lib/conversation/types';
import type { Protocol } from '@/lib/protocol/types';
import type { ProtocolProblem } from '@/lib/protocol/validate';
import type { StimulusMilestoneEvent } from '@/lib/stimulus/bridge';
import type { StimulusImage } from '@/lib/stimulus/image';
import type { AIProviderType } from '@/types';

/** A practice turn as the route takes it back: the interviewer's report travels with its words. */
export type PracticeTurn =
  | Pick<Extract<Turn, { role: 'participant' }>, 'role' | 'text'>
  | Pick<Extract<Turn, { role: 'interviewer' }>, 'role' | 'text' | 'covered' | 'revisit' | 'profile'>;

export type InterviewerPracticeReply = Pick<Extract<Turn, { role: 'interviewer' }>, 'text' | 'covered' | 'revisit' | 'profile' | 'concludes'>;

export interface PracticeTurnInput {
  studyId: string;
  protocol: Protocol;
  language: InterviewLanguage;
  turns: PracticeTurn[];
  minutesSinceStart: number;
  stimulusEvents?: StimulusMilestoneEvent[];
  /** The prototype as the participant shared it for this turn; sent once and stored nowhere. */
  stimulusImage?: StimulusImage;
}

export type PracticeReply =
  | { status: 'reply'; reply: InterviewerPracticeReply }
  /** The route refused the draft before any model call. */
  | { status: 'refused'; problems: ProtocolProblem[] }
  | { status: 'limited' }
  | { status: 'failed' };

export type RequestPracticeTurn = (input: PracticeTurnInput) => Promise<PracticeReply>;

function isReply(value: unknown): value is InterviewerPracticeReply {
  if (typeof value !== 'object' || value === null) return false;
  const reply = value as Record<string, unknown>;
  return typeof reply.text === 'string' && reply.text.trim() !== ''
    && Array.isArray(reply.covered) && Array.isArray(reply.revisit) && Array.isArray(reply.profile)
    && typeof reply.concludes === 'boolean';
}

export const requestPracticeTurn: RequestPracticeTurn = async ({
  studyId,
  protocol,
  language,
  turns,
  minutesSinceStart,
  stimulusEvents,
  stimulusImage,
}) => {
  let response: Response;
  try {
    response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/try`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol,
        language,
        turns,
        minutesSinceStart,
        ...(stimulusEvents && stimulusEvents.length > 0 ? { stimulusEvents } : {}),
        ...(stimulusImage ? { stimulusImage } : {}),
      }),
    });
  } catch {
    return { status: 'failed' };
  }
  const body = await response.json().catch(() => null) as { reply?: unknown; problems?: unknown } | null;
  if (response.ok && isReply(body?.reply)) return { status: 'reply', reply: body.reply };
  if (response.status === 400 && Array.isArray(body?.problems)) return { status: 'refused', problems: body.problems as ProtocolProblem[] };
  if (response.status === 429) return { status: 'limited' };
  return { status: 'failed' };
};

export interface PracticeSpeechInput {
  studyId: string;
  text: string;
  language: InterviewLanguage;
  provider: AIProviderType;
}

export type PracticeSpeech = { status: 'audio'; blob: Blob } | { status: 'unavailable' };

export type RequestPracticeSpeech = (input: PracticeSpeechInput) => Promise<PracticeSpeech>;

/** One interviewer question as audio from the voice service; anything but audio is `unavailable`. */
export const requestPracticeSpeech: RequestPracticeSpeech = async ({ studyId, text, language, provider }) => {
  try {
    const response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, language, provider }),
    });
    if (!response.ok || !(response.headers.get('Content-Type') ?? '').startsWith('audio/')) return { status: 'unavailable' };
    const blob = await response.blob();
    return blob.size > 0 ? { status: 'audio', blob } : { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
};
