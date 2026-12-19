// @vitest-environment node

// POST /p/api/speak (turnSeq-only admission, store-owned text, binary audio) and
// POST /p/api/turn (validated stimulusImage and raised 512 KiB bound). Real
// configuration, readiness gate, participant tokens/cookies and DO client; only
// the WorkspaceStore object is scripted and global fetch is the synthetic TTS.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analysisQueue,
  clearInvocation,
  CLOUDFLARE_ENV,
  cloudflareEnv,
  installInvocation,
  ORIGIN,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
} from '../fixtures/workerRuntime';
import { makeProtocol } from '../fixtures/protocol';
import { CF_AIG_HEADERS } from '../fixtures/syntheticProvider';

import { POST as enterPOST } from '@/app/p/api/enter/route';
import { POST as consentPOST } from '@/app/p/api/consent/route';
import { POST as turnPOST } from '@/app/p/api/turn/route';
import { POST as speakPOST } from '@/app/p/api/speak/route';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import { hmacSha256Hex } from '@/lib/digest';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { getParticipantRateLimitCounters } from '@/lib/rateLimit';
import type { EnterLinkReply, SessionPage } from '@/lib/storage/methods';
import type { Session, Turn } from '@/lib/conversation/types';
import type { ParticipantOperation } from '@/lib/rateLimit';

const STUDY_ID = 'study-speak-p';
const LINK_CODE = `${'S'.repeat(21)}_${'q'.repeat(21)}`;
const LINK_ID = createHash('sha256').update(LINK_CODE).digest('hex');
const REVISION = 3;
const T0 = Date.now();
const ENDS_BY = Date.now() + 7 * 24 * 60 * 60 * 1000;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const protocol = makeProtocol();
const offered: Extract<EnterLinkReply, { status: 'offered' }> = {
  status: 'offered',
  linkId: LINK_ID,
  studyId: STUDY_ID,
  revision: REVISION,
  ground: 'teal',
  languages: protocol.languages,
  page: protocol.languages.map((language) => renderConsentPage(protocol, language)),
};

function sessionFor(input: { sessionDigest: string; language: Session['language'] }): Session {
  return {
    idDigest: input.sessionDigest,
    studyId: STUDY_ID,
    linkId: LINK_ID,
    revision: REVISION,
    language: input.language,
    acceptedAt: T0,
    lastTurnAt: T0,
    endsBy: ENDS_BY,
  };
}

const REPLY_TURN: Turn = {
  seq: 2,
  at: T0 + 1,
  role: 'interviewer',
  text: 'Stored interviewer question.',
  covered: [],
  revisit: [],
  profile: [],
  concludes: false,
  execution: { release: '6.6.0+test', model: 'gemini-4-carbon-001', routedProvider: null },
};

async function budgetOf(operation: ParticipantOperation, handle: string) {
  const counters = getParticipantRateLimitCounters(STUDY_ID, operation, { sessionId: handle, linkId: LINK_ID })!;
  return {
    counters: await Promise.all(counters.map(async (counter) => ({
      ...counter,
      key: await hmacSha256Hex(CLOUDFLARE_ENV.RATE_LIMIT_SALT, counter.key),
    }))),
  };
}

const workspace = scriptedWorkspace();
const PCM = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
let ttsRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
let ttsStatus = 200;

beforeEach(() => {
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
    { kind: 'address', address: '203.0.113.33' },
  );
  workspace.reset();
  ttsRequests = [];
  ttsStatus = 200;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    ttsRequests.push({
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body: JSON.parse(await request.text()),
    });
    return Response.json({
      candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: Buffer.from(PCM).toString('base64') } }] } }],
      modelVersion: 'gemini-3.8-flash-lite-tts',
    }, { status: ttsStatus });
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearInvocation();
});

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function startedSession() {
  scriptMethod(workspace, 'enterLink', () => offered);
  scriptMethod(workspace, 'startSession', (input) => ({ status: 'started', session: sessionFor(input) }));
  const enterResponse = await enterPOST(post('/p/api/enter', { code: LINK_CODE }));
  const { offer } = await enterResponse.json();
  const response = await consentPOST(post('/p/api/consent', { offer, language: 'fr' }));
  const { handle } = await response.json();
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  workspace.calls.length = 0;
  return { handle: handle as string, headers: { Cookie: cookie, [PARTICIPANT_SESSION_HEADER]: handle as string } };
}

describe('POST /p/api/speak', () => {
  it('admits only turnSeq, speaks the store-supplied text, and returns uncached binary audio', async () => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'admitSpeech', () => ({
      status: 'admitted',
      text: 'Stored interviewer question.',
      language: 'fr',
      interviewProvider: 'gemini',
    }));

    // A participant-supplied `text` field in the JSON must never be spoken.
    const response = await speakPOST(post('/p/api/speak', { turnSeq: 2, text: 'participant supplied text' }, headers));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const audio = new Uint8Array(await response.arrayBuffer());
    expect(audio.byteLength).toBe(44 + PCM.byteLength);
    expect(String.fromCharCode(...audio.subarray(0, 4))).toBe('RIFF');
    expect(Array.from(audio.subarray(44))).toEqual(Array.from(PCM));

    expect(workspace.inputs('admitSpeech')).toEqual([{
      sessionDigest: sha256(handle),
      turnSeq: 2,
      budget: await budgetOf('speak', handle),
      now: expect.any(Number),
    }]);
    expect(ttsRequests).toHaveLength(1);
    expect(ttsRequests[0].url).toContain('/google-ai-studio/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
    expect(ttsRequests[0].body.contents).toEqual([{ role: 'user', parts: [{ text: 'Stored interviewer question.' }] }]);
    expect(JSON.stringify(ttsRequests[0].body)).not.toContain('participant supplied text');
    const cfAig = Object.keys(ttsRequests[0].headers).filter((name) => name.startsWith('cf-aig-')).sort();
    expect(cfAig).toEqual(CF_AIG_HEADERS);
  });

  it('refuses without a participant session before touching the store or reading TTS', async () => {
    const response = await speakPOST(post('/p/api/speak', { turnSeq: 1 }));
    expect(response.status).toBe(401);
    expect(workspace.calls).toEqual([]);
    expect(ttsRequests).toEqual([]);
  });

  it.each([
    { turnSeq: 0 },
    { turnSeq: -3 },
    { turnSeq: 1.5 },
    { turnSeq: '2' },
    { turnSeq: Number.MAX_SAFE_INTEGER + 1 },
    {},
  ])('refuses malformed turnSeq %j before admission', async (body) => {
    const { headers } = await startedSession();
    const response = await speakPOST(post('/p/api/speak', body, headers));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ status: 'malformed' });
    expect(workspace.inputs('admitSpeech')).toEqual([]);
    expect(ttsRequests).toEqual([]);
  });

  it('refuses bodies over 1,024 bytes before admission', async () => {
    const { headers } = await startedSession();
    const response = await speakPOST(post('/p/api/speak', { turnSeq: 1, pad: 'x'.repeat(1_100) }, headers));
    expect(response.status).toBe(413);
    expect(workspace.inputs('admitSpeech')).toEqual([]);
  });

  it.each([
    [{ status: 'not-offered' }, 403],
    [{ status: 'not-found' }, 404],
    [{ status: 'ended' }, 410],
    [{ status: 'limited', retryAfterSeconds: 45 }, 429],
  ] as const)('maps admitSpeech refusal %j to HTTP %i with no provider call', async (reply, http) => {
    const { headers } = await startedSession();
    scriptMethod(workspace, 'admitSpeech', () => reply);
    const response = await speakPOST(post('/p/api/speak', { turnSeq: 2 }, headers));
    expect(response.status).toBe(http);
    expect((await response.json()).status).toBe(reply.status);
    if (reply.status === 'limited') expect(response.headers.get('retry-after')).toBe('45');
    expect(ttsRequests).toEqual([]);
  });

  it('returns 503 speech-unavailable before admission when no TTS key is configured', async () => {
    const { headers } = await startedSession();
    installInvocation(
      {
        ...cloudflareEnv({ AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'sk-ant-synthetic-only', GEMINI_API_KEY: undefined }),
        WORKSPACE_STORE: workspace.namespace,
        ANALYSIS_QUEUE: analysisQueue,
      },
      { kind: 'address', address: '203.0.113.33' },
    );
    const response = await speakPOST(post('/p/api/speak', { turnSeq: 2 }, headers));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'speech-unavailable' });
    expect(workspace.methods()).not.toContain('admitSpeech');
    expect(ttsRequests).toEqual([]);
  });

  it('returns 502 speech-failed on a single failed provider call', async () => {
    const { headers } = await startedSession();
    ttsStatus = 500;
    scriptMethod(workspace, 'admitSpeech', () => ({
      status: 'admitted', text: 'Question', language: 'fr', interviewProvider: 'gemini',
    }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await speakPOST(post('/p/api/speak', { turnSeq: 2 }, headers));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ status: 'speech-failed' });
    expect(ttsRequests).toHaveLength(1);
  });
});

describe('POST /p/api/turn with stimulusImage', () => {
  const pngBase64 = (size: number) => {
    const bytes = new Uint8Array(size);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    return Buffer.from(bytes).toString('base64');
  };

  it('accepts and passes a normalized stimulusImage above the old 256 KiB body cap into beginTurn', async () => {
    const { handle, headers } = await startedSession();
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [REPLY_TURN] }));
    const data = pngBase64(200_000);
    const payload = {
      kind: 'answer',
      messageId: 'message-image-1',
      text: 'Voici ce que je vois sur la page.',
      stimulusEvents: [{ atMs: 1200, kind: 'action', label: 'clicked-cta', detail: null }],
      stimulusImage: { mediaType: 'image/png', data: `data:image/png;base64,${data}` },
    };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(256 * 1024);

    const response = await turnPOST(post('/p/api/turn', payload, headers));

    expect(response.status).toBe(200);
    const inputs = workspace.inputs('beginTurn');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].sessionDigest).toBe(sha256(handle));
    expect(inputs[0].request).toEqual({
      kind: 'answer',
      messageId: 'message-image-1',
      text: 'Voici ce que je vois sur la page.',
      stimulusEvents: [{ atMs: 1200, kind: 'action', label: 'clicked-cta', detail: null }],
      stimulusImage: { mediaType: 'image/png', data },
    });
  });

  it('rejects a malformed stimulusImage with 400 and never calls beginTurn', async () => {
    const { headers } = await startedSession();
    const response = await turnPOST(post('/p/api/turn', {
      kind: 'answer',
      messageId: 'message-image-2',
      text: 'An answer',
      stimulusImage: { mediaType: 'image/png', data: 'bm90LWEtcG5n' },
    }, headers));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ status: 'malformed' });
    expect(workspace.inputs('beginTurn')).toEqual([]);
  });

  it('omits stimulusImage from beginTurn when none is sent', async () => {
    const { headers } = await startedSession();
    scriptMethod(workspace, 'beginTurn', () => ({ status: 'recorded', turns: [REPLY_TURN] }));
    const response = await turnPOST(post('/p/api/turn', {
      kind: 'answer', messageId: 'message-plain-1', text: 'Just words',
    }, headers));

    expect(response.status).toBe(200);
    expect(workspace.inputs('beginTurn')[0].request).toEqual({
      kind: 'answer', messageId: 'message-plain-1', text: 'Just words',
    });
  });
});
