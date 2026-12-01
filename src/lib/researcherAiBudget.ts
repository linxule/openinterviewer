// Person-scoped researcher AI budget policy and counter builders.
// Each person's personal window is keyed by `sha256Hex("researcher-person\0" + email)`,
// which the Durable Object client HMAC-salts with RATE_LIMIT_SALT before RPC;
// `researcher` is the installation-wide daily window.

import { NextResponse } from 'next/server';
import { sha256Hex } from './digest';
import {
  RESEARCHER_AI_KEY_PREFIX,
  type ResearcherAiCounter,
  type ResearcherAiOperation,
} from './storage/types';

type Window = { maximum: number; windowSeconds: number };

export const RESEARCHER_AI_POLICY: Record<ResearcherAiOperation, { session: Window; researcher: Window }> = {
  greeting: {
    session: { maximum: 10, windowSeconds: 600 },
    researcher: { maximum: 200, windowSeconds: 86_400 },
  },
  interview: {
    session: { maximum: 60, windowSeconds: 3_600 },
    researcher: { maximum: 1_000, windowSeconds: 86_400 },
  },
  transcribe: {
    session: { maximum: 40, windowSeconds: 3_600 },
    researcher: { maximum: 300, windowSeconds: 86_400 },
  },
  synthesis: {
    session: { maximum: 10, windowSeconds: 3_600 },
    researcher: { maximum: 100, windowSeconds: 86_400 },
  },
  aggregate: {
    session: { maximum: 20, windowSeconds: 3_600 },
    researcher: { maximum: 100, windowSeconds: 86_400 },
  },
  exploration: {
    session: { maximum: 20, windowSeconds: 3_600 },
    researcher: { maximum: 100, windowSeconds: 86_400 },
  },
  followup: {
    session: { maximum: 20, windowSeconds: 3_600 },
    researcher: { maximum: 100, windowSeconds: 86_400 },
  },
  analysis: {
    session: { maximum: 100, windowSeconds: 3_600 },
    researcher: { maximum: 500, windowSeconds: 86_400 },
  },
};

const LIMITED_MESSAGE = 'Too many AI requests from this workspace. Please wait before trying again.';
const UNAVAILABLE_MESSAGE = 'Unable to verify AI request limits. Please try again later.';

/**
 * Person-scoped and workspace-wide counters for `operation`, in policy order.
 * Raw email addresses never appear in budget keys.
 */
export async function personAiCounters(
  email: string,
  operation: ResearcherAiOperation,
): Promise<ResearcherAiCounter[]> {
  const personSubject = await sha256Hex(`researcher-person\u0000${email}`);
  const policy = RESEARCHER_AI_POLICY[operation];
  return [
    {
      key: `${RESEARCHER_AI_KEY_PREFIX}${operation}:person:${policy.session.windowSeconds}:${personSubject}`,
      ...policy.session,
    },
    {
      key: `${RESEARCHER_AI_KEY_PREFIX}${operation}:researcher:${policy.researcher.windowSeconds}:workspace`,
      ...policy.researcher,
    },
  ];
}

export function researcherAiLimitedResponse(retryAfterSeconds: number): NextResponse {
  const seconds = Number.isFinite(retryAfterSeconds) ? Math.max(1, Math.ceil(retryAfterSeconds)) : 60;
  return NextResponse.json(
    { error: LIMITED_MESSAGE, retryable: true },
    { status: 429, headers: { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' } },
  );
}

export function researcherAiUnavailableResponse(): NextResponse {
  return NextResponse.json(
    { error: UNAVAILABLE_MESSAGE, retryable: true },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
