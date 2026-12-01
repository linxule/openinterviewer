// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  getParticipantSessionCookieName,
  getCookieValue,
  PARTICIPANT_SESSION_COOKIE_NAME,
  PARTICIPANT_SESSION_HEADER_NAME,
} from '@/lib/auth';
import {
  PARTICIPANT_SESSION_HANDLE_PATTERN,
  PARTICIPANT_SESSION_HEADER,
  PREVIEW_HEADER,
  buildParticipantOrPreviewHeaders,
} from '@/services/participantHeaders';

const sessionHandle = 'participant-handle-a-123456';

function expectKeys(headers: Record<string, string>, extra: string[] = []) {
  expect(Object.keys(headers).sort()).toEqual(['Content-Type', ...extra].sort());
}

describe('buildParticipantOrPreviewHeaders', () => {
  it('emits only preview authority when researcherPreview is true', () => {
    const headers = buildParticipantOrPreviewHeaders({
      researcherPreview: true,
      participantSessionHandle: sessionHandle,
    });

    expect(headers[PREVIEW_HEADER]).toBe('1');
    expect(headers[PARTICIPANT_SESSION_HEADER]).toBeUndefined();
    expectKeys(headers, [PREVIEW_HEADER]);
  });

  it('emits only a matching participant session handle', () => {
    const headers = buildParticipantOrPreviewHeaders({
      researcherPreview: false,
      participantSessionHandle: sessionHandle,
    });

    expect(headers[PARTICIPANT_SESSION_HEADER]).toBe(sessionHandle);
    expect(headers[PREVIEW_HEADER]).toBeUndefined();
    expectKeys(headers, [PARTICIPANT_SESSION_HEADER]);
  });

  it.each([
    { label: 'missing', handle: undefined },
    { label: 'null', handle: null },
    { label: 'empty', handle: '' },
    { label: 'whitespace', handle: '   ' },
    { label: '15-char', handle: 'a'.repeat(15) },
    { label: '129-char', handle: 'a'.repeat(129) },
    { label: 'space', handle: 'handle with space' },
    { label: 'path', handle: '../not-a-handle' },
  ])('emits no authority for $label handles', ({ handle }) => {
    const headers = buildParticipantOrPreviewHeaders({
      researcherPreview: false,
      participantSessionHandle: handle,
    });

    expect(headers[PREVIEW_HEADER]).toBeUndefined();
    expect(headers[PARTICIPANT_SESSION_HEADER]).toBeUndefined();
    expectKeys(headers);
  });

  it('treats a malformed cookie value as absent without disturbing other cookies', () => {
    const req = new Request('https://study.example', { headers: { Cookie: 'broken=%zz; intact=two%20words' } });
    expect(getCookieValue(req, 'broken')).toBeNull();
    expect(getCookieValue(req, 'intact')).toBe('two words');
  });

  it('agrees with auth.ts on header name and handle acceptance', () => {
    expect(PARTICIPANT_SESSION_HEADER.toLowerCase()).toBe(PARTICIPANT_SESSION_HEADER_NAME);
    expect(PARTICIPANT_SESSION_HANDLE_PATTERN.source).toBe('^[a-zA-Z0-9_-]{16,128}$');
    expect(getParticipantSessionCookieName(sessionHandle)).toBe(`${PARTICIPANT_SESSION_COOKIE_NAME}-${sessionHandle}`);
    expect(getParticipantSessionCookieName('short')).toBe(PARTICIPANT_SESSION_COOKIE_NAME);
  });
});
