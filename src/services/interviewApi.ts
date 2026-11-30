// Client-side service that calls API routes
// API keys are kept server-side - this file runs in the browser

import {
  StudyConfig,
  ParticipantProfile,
  InterviewMessage,
  SynthesisResult,
  BehaviorData,
  AIInterviewResponse,
  QuestionProgress
} from '@/types';
import { logRequestFailure } from '@/lib/requestLog';
import { buildParticipantOrPreviewHeaders } from '@/services/participantHeaders';
import type { InterviewLanguage } from '@/lib/i18n/languages';

// Participant authority is a short-lived HttpOnly same-site cookie. Share-link
// codes and session credentials are never exposed to this JavaScript service.

// Thrown for any non-OK API response so callers can distinguish a rate limit
// (429, with a server-provided Retry-After) from every other failure without
// parsing the message string.
export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfterSeconds: number | null,
    /** The response body's `code`, when it names the refusal. */
    public readonly code: string | null
  ) {
    super(`API error: ${status}`);
    this.name = 'ApiRequestError';
  }
}

export async function apiRequestError(response: Response): Promise<ApiRequestError> {
  const header = response.headers.get('Retry-After');
  const seconds = header ? Number.parseInt(header, 10) : Number.NaN;
  const body: unknown = await response.json().catch(() => null);
  const code = body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string'
    ? (body as { code: string }).code
    : null;
  return new ApiRequestError(response.status, Number.isFinite(seconds) && seconds >= 0 ? seconds : null, code);
}

// Generate AI interviewer response
export const generateInterviewResponse = async (
  history: InterviewMessage[],
  studyConfig: StudyConfig,
  participantProfile: ParticipantProfile | null,
  questionProgress: QuestionProgress,
  currentContext: string,
  researcherPreview = false,
  participantSessionHandle?: string | null,
  language?: InterviewLanguage
): Promise<AIInterviewResponse> => {
  try {
    const response = await fetch('/api/interview', {
      method: 'POST',
      headers: buildParticipantOrPreviewHeaders({
        researcherPreview,
        participantSessionHandle,
      }),
      body: JSON.stringify({
        history,
        studyConfig,
        participantProfile,
        questionProgress,
        currentContext,
        ...(language ? { language } : {})
      })
    });

    if (!response.ok) {
      throw await apiRequestError(response);
    }

    return await response.json();
  } catch (error) {
    logRequestFailure({ event: 'route.failure' }, error);
    throw error;
  }
};

// Get initial interview greeting
export const getInterviewGreeting = async (
  studyConfig: StudyConfig,
  researcherPreview = false,
  participantSessionHandle?: string | null,
  language?: InterviewLanguage
): Promise<string> => {
  try {
    const response = await fetch('/api/greeting', {
      method: 'POST',
      headers: buildParticipantOrPreviewHeaders({
        researcherPreview,
        participantSessionHandle,
      }),
      body: JSON.stringify({ studyConfig, ...(language ? { language } : {}) })
    });

    if (!response.ok) {
      throw await apiRequestError(response);
    }

    const data = await response.json();
    return data.greeting;
  } catch (error) {
    logRequestFailure({ event: 'route.failure' }, error);
    throw error;
  }
};

// Synthesize interview patterns
export const synthesizeInterview = async (
  history: InterviewMessage[],
  studyConfig: StudyConfig,
  behaviorData: BehaviorData,
  participantProfile: ParticipantProfile | null,
  researcherPreview = false,
  participantSessionHandle?: string | null
): Promise<SynthesisResult> => {
  try {
    const response = await fetch('/api/synthesis', {
      method: 'POST',
      headers: buildParticipantOrPreviewHeaders({
        researcherPreview,
        participantSessionHandle,
      }),
      body: JSON.stringify({
        history,
        studyConfig,
        behaviorData,
        participantProfile
      })
    });

    if (!response.ok) {
      throw await apiRequestError(response);
    }

    return await response.json();
  } catch (error) {
    logRequestFailure({ event: 'route.failure' }, error);
    throw error;
  }
};
