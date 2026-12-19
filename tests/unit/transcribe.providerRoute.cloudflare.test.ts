// @vitest-environment node

// POST /p/api/transcribe backend routing: 'installation' (and older replies
// without `mode`) transcribe on Workers AI and never through AI Gateway;
// 'provider' transcribes through AI Gateway and never on Workers AI.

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
import { encodeWav } from '@/lib/voice/wavClip';
import { WORKERS_AI_TRANSCRIPTION_MODEL } from '@/lib/transcription/workersAi';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import type { EnterLinkReply, SessionPage } from '@/lib/storage/methods';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import type { Session } from '@/lib/conversation/types';
import { POST as enterPOST } from '@/app/p/api/enter/route';
import { POST as consentPOST } from '@/app/p/api/consent/route';
import { POST as transcribePOST } from '@/app/p/api/transcribe/route';

const STUDY_ID = 'study-transcribe-route';
const LINK_CODE = `${'T'.repeat(21)}_${'v'.repeat(21)}`;
const LINK_ID = 'a'.repeat(64);
const REVISION = 2;
const T0 = Date.now();
const ENDS_BY = Date.now() + 86_400_000;
const CLIP = encodeWav(new Float32Array(1_600).map((_, i) => Math.sin(i / 10) * 0.2));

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

const workspace = scriptedWorkspace();
const aiRun = vi.fn();
let gatewayBodies: Array<Record<string, unknown>> = [];

function installEnv(envOverrides: Record<string, string | undefined> = {}, withAiBinding = true) {
  installInvocation(
    {
      ...cloudflareEnv({ OPENAI_API_KEY: 'synthetic-openai-provider-key', ...envOverrides }),
      WORKSPACE_STORE: workspace.namespace,
      ANALYSIS_QUEUE: analysisQueue,
      ...(withAiBinding ? { AI: { run: aiRun } } : {}),
    },
    { kind: 'address', address: '203.0.113.44' },
  );
}

beforeEach(() => {
  stubEnv(CLOUDFLARE_ENV);
  aiRun.mockReset();
  aiRun.mockResolvedValue({ text: ' installation words ' });
  installEnv();
  workspace.reset();
  gatewayBodies = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      gatewayBodies.push({ formModel: form.get('model') });
      return Response.json({ text: ' provider openai text ' });
    }
    gatewayBodies.push(JSON.parse(await request.text()));
    return Response.json({
      id: 'i1',
      model: 'gemini-3.5-transcribe',
      status: 'completed',
      role: 'model',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: ' provider gemini text ' }] }],
    });
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearInvocation();
});

async function sessionHeaders() {
  scriptMethod(workspace, 'enterLink', () => offered);
  scriptMethod(workspace, 'startSession', (input) => ({ status: 'started', session: sessionFor(input) }));
  const enterResponse = await enterPOST(new Request(`${ORIGIN}/p/api/enter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: LINK_CODE }),
  }));
  const { offer } = await enterResponse.json();
  const consentResponse = await consentPOST(new Request(`${ORIGIN}/p/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offer, language: 'fr' }),
  }));
  const { handle } = await consentResponse.json();
  const cookie = consentResponse.headers.get('set-cookie')!.split(';')[0];
  workspace.calls.length = 0;
  return { Cookie: cookie, [PARTICIPANT_SESSION_HEADER]: handle as string };
}

function clipRequest(headers: Record<string, string>): Request {
  return new Request(`${ORIGIN}/p/api/transcribe`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'audio/wav' },
    body: CLIP as BodyInit,
  });
}

describe('POST /p/api/transcribe mode routing', () => {
  it.each(['installation', undefined] as const)('routes mode %s to Workers AI and never to AI Gateway', async (mode) => {
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'fr', ...(mode ? { mode } : {}),
    }));

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'installation words' });
    expect(aiRun).toHaveBeenCalledTimes(1);
    expect(aiRun).toHaveBeenCalledWith(WORKERS_AI_TRANSCRIPTION_MODEL, expect.objectContaining({ language: 'fr' }));
    expect(gatewayBodies).toEqual([]);
  });

  it("routes mode 'provider' with interviewProvider gemini to Gemini over AI Gateway and never to Workers AI", async () => {
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini',
    }));

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'provider gemini text' });
    expect(aiRun).not.toHaveBeenCalled();
    expect(gatewayBodies).toHaveLength(1);
    expect(gatewayBodies[0].model).toBe('gemini-3.5-transcribe');
  });

  it("routes mode 'provider' with interviewProvider openai to OpenAI gpt-transcribe over AI Gateway and never to Workers AI", async () => {
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'es', mode: 'provider', interviewProvider: 'openai',
    }));

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'provider openai text' });
    expect(aiRun).not.toHaveBeenCalled();
    expect(gatewayBodies).toEqual([{ formModel: 'gpt-transcribe' }]);
  });

  it('allows provider voice before admission when no Workers AI binding exists (checks OR of backends first)', async () => {
    installEnv({}, false);
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini',
    }));

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(200);
    expect(workspace.inputs('admitTranscription')).toHaveLength(1);
    expect(gatewayBodies).toHaveLength(1);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("never substitutes Workers AI when mode is 'provider' but provider audio is unavailable after admission", async () => {
    installEnv({ AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'sk-ant-synthetic', GEMINI_API_KEY: undefined, OPENAI_API_KEY: undefined }, true);
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini',
    }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'voice-unavailable' });
    expect(workspace.inputs('admitTranscription')).toHaveLength(1);
    expect(aiRun).not.toHaveBeenCalled();
    expect(gatewayBodies).toEqual([]);
  });

  it("returns 503 voice-unavailable before admission when neither Workers AI binding nor provider audio is available", async () => {
    installEnv({ GEMINI_API_KEY: undefined, OPENAI_API_KEY: undefined, AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'sk-ant-synthetic' }, false);
    const headers = await sessionHeaders();
    scriptMethod(workspace, 'admitTranscription', () => ({
      status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'gemini',
    }));

    const response = await transcribePOST(clipRequest(headers));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'voice-unavailable' });
    expect(workspace.inputs('admitTranscription')).toHaveLength(0);
  });

  it.each(['claude', 'openrouter'] as const)(
    "returns 503 voice-unavailable with zero network calls when interviewProvider is %s under mode 'provider'",
    async (interviewProvider) => {
      const headers = await sessionHeaders();
      scriptMethod(workspace, 'admitTranscription', () => ({
        status: 'admitted', language: 'fr', mode: 'provider', interviewProvider,
      }));

      const response = await transcribePOST(clipRequest(headers));

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ status: 'voice-unavailable' });
      expect(aiRun).not.toHaveBeenCalled();
      expect(gatewayBodies).toEqual([]);
    },
  );
});
