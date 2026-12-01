// Participant session cookie and offer signing helpers.
// Researcher sign-in is verified separately through Cloudflare Access assertions
// (src/lib/accessAuth.ts); participant authority uses PARTICIPANT_TOKEN_SECRET.

import { currentWorkerInvocation } from './runtime/workerInvocation';

export const TOKEN_ISSUER = 'openinterviewer';
export const PARTICIPANT_AUDIENCE = 'openinterviewer:participant-session';
export const PARTICIPANT_TOKEN_TYPE = 'participant-session';
export const PARTICIPANT_SESSION_COOKIE_NAME = 'participant-session';
export const PARTICIPANT_SESSION_HEADER_NAME = 'x-openinterviewer-participant-session';
const PARTICIPANT_SESSION_HANDLE_PATTERN = /^[a-zA-Z0-9_-]{16,128}$/;

export function getParticipantSessionCookieName(sessionHandle?: string | null): string {
  return sessionHandle && PARTICIPANT_SESSION_HANDLE_PATTERN.test(sessionHandle)
    ? `${PARTICIPANT_SESSION_COOKIE_NAME}-${sessionHandle}`
    : PARTICIPANT_SESSION_COOKIE_NAME;
}

export function getParticipantSigningSecret(): Uint8Array {
  const fromInvocation = currentWorkerInvocation()?.env.PARTICIPANT_TOKEN_SECRET;
  const secret = typeof fromInvocation === 'string' ? fromInvocation : process.env.PARTICIPANT_TOKEN_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('PARTICIPANT_TOKEN_SECRET must be set to a strong secret (>= 32 characters)');
  }
  return new TextEncoder().encode(secret);
}

/**
 * Parse a cookie value by name from a standard Request Cookie header.
 */
export function getCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      try {
        return decodeURIComponent(trimmed.slice(eqIndex + 1).trim());
      } catch (error) {
        if (error instanceof URIError) return null;
        throw error;
      }
    }
  }
  return null;
}
