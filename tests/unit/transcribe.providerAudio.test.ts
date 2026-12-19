// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GEMINI_TRANSCRIBE_MODEL,
  DEFAULT_OPENAI_TRANSCRIBE_MODEL,
  ISO_639_1,
  providerAudioAvailable,
  transcribeProviderAudio,
} from '@/lib/transcription/providerAudio';
import { encodeWav } from '@/lib/voice/wavClip';
import { CF_AIG_HEADERS } from '../fixtures/syntheticProvider';

const ENV = {
  CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CF_AI_GATEWAY_ID: 'stt-test',
  CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
  GEMINI_API_KEY: 'synthetic-gemini-stt-key',
  OPENAI_API_KEY: 'synthetic-openai-stt-key',
};
const BASE = `https://gateway.ai.cloudflare.com/v1/${ENV.CF_AI_GATEWAY_ACCOUNT_ID}/${ENV.CF_AI_GATEWAY_ID}`;
const CLIP = encodeWav(new Float32Array(1_600).map((_, i) => Math.sin(i / 10) * 0.2));

type Captured = { url: string; headers: Record<string, string>; request: Request };
let captured: Captured[] = [];
let respond: (request: Request) => Response | Promise<Response> = () => {
  throw new Error('respond not configured');
};

const realFetch = globalThis.fetch;

beforeEach(() => {
  captured = [];
  respond = () => {
    throw new Error('respond not configured');
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    // OpenAI's `toFile` checks File support via `fetch('data:,')`.
    if (request.url.startsWith('data:')) return realFetch(input, init);
    captured.push({ url: request.url, headers: Object.fromEntries(request.headers.entries()), request });
    return respond(request);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function expectExactCfAig(headers: Record<string, string>) {
  expect(Object.keys(headers).filter((name) => name.startsWith('cf-aig-')).sort()).toEqual(CF_AIG_HEADERS);
  expect(headers['cf-aig-authorization']).toBe(`Bearer ${ENV.CF_AI_GATEWAY_TOKEN}`);
  expect(headers['cf-aig-collect-log']).toBe('false');
  expect(headers['cf-aig-collect-log-payload']).toBe('false');
  expect(headers['cf-aig-skip-cache']).toBe('true');
  expect(headers['cf-aig-max-attempts']).toBe('1');
  expect(headers['cf-aig-no-wholesale']).toBe('true');
}

describe('transcribeProviderAudio over Cloudflare AI Gateway', () => {
  it('transcribes with gemini-3.5-transcribe via Interactions on google-ai-studio with audio/wav inlineData and store:false', async () => {
    respond = () => Response.json({
      id: 'i1',
      model: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      status: 'completed',
      role: 'model',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: '  Bonjour tout le monde.  ' }] }],
    });

    const outcome = await transcribeProviderAudio(CLIP, 'fr', { interviewProvider: 'gemini', env: ENV });

    expect(outcome).toEqual({ ok: true, text: 'Bonjour tout le monde.' });
    expect(captured).toHaveLength(1);
    const url = new URL(captured[0].url);
    expect(`${url.origin}${url.pathname}`).toBe(`${BASE}/google-ai-studio/v1beta/interactions`);
    expect(url.searchParams.get('key')).toBe(ENV.GEMINI_API_KEY);
    expectExactCfAig(captured[0].headers);

    const body = JSON.parse(await captured[0].request.text());
    expect(body.model).toBe('gemini-3.5-transcribe');
    expect(body.store).toBe(false);
    expect(Array.isArray(body.input)).toBe(true);
    expect(body.input[0].type).toBe('text');
    expect(body.input[0].text).toContain('French');
    expect(body.input[1]).toEqual({
      type: 'audio',
      mime_type: 'audio/wav',
      data: Buffer.from(CLIP).toString('base64'),
    });
  });

  it('transcribes with gpt-transcribe via multipart audio/transcriptions with ISO language and exact cf-aig headers', async () => {
    respond = () => Response.json({ text: '  Une réponse parlée.  ' });

    const outcome = await transcribeProviderAudio(CLIP, 'fr', { interviewProvider: 'openai', env: ENV });

    expect(outcome).toEqual({ ok: true, text: 'Une réponse parlée.' });
    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe(`${BASE}/openai/audio/transcriptions`);
    expectExactCfAig(captured[0].headers);
    expect(captured[0].headers.authorization).toBe(`Bearer ${ENV.OPENAI_API_KEY}`);

    const form = await captured[0].request.formData();
    expect(form.get('model')).toBe('gpt-transcribe');
    expect(form.get('language')).toBeNull();
    const langEntries = [...form.entries()].filter(([key]) => key === 'languages' || key === 'languages[]');
    expect(langEntries.map(([, value]) => value)).toEqual(['fr']);
    const file = form.get('file') as File;
    expect(file.name).toBe('clip.wav');
    expect(file.type).toBe('audio/wav');
    expect(file.size).toBe(CLIP.byteLength);
    expect(form.has('store')).toBe(false);
  });

  it('uses ISO 639-1 codes for all interview languages', () => {
    expect(ISO_639_1).toEqual({ en: 'en', zh: 'zh', fr: 'fr', ja: 'ja', ko: 'ko', es: 'es' });
  });

  it('chooses Gemini for gemini, OpenAI for openai, and refuses cross-provider fallback for claude/openrouter/undefined with zero requests', async () => {
    const calls: string[] = [];
    respond = (request) => {
      calls.push(new URL(request.url).pathname);
      if (request.url.includes('google-ai-studio')) {
        return Response.json({
          id: 'i1', model: DEFAULT_GEMINI_TRANSCRIBE_MODEL, status: 'completed', role: 'model',
          steps: [{ type: 'model_output', content: [{ type: 'text', text: 'ok' }] }],
        });
      }
      return Response.json({ text: 'ok' });
    };

    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: ENV })).toEqual({ ok: true, text: 'ok' });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'openai', env: ENV })).toEqual({ ok: true, text: 'ok' });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'claude', env: ENV })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'openrouter', env: ENV })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await transcribeProviderAudio(CLIP, 'en', { env: ENV })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: { ...ENV, GEMINI_API_KEY: undefined } })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'openai', env: { ...ENV, OPENAI_API_KEY: undefined } })).toEqual({ ok: false, reason: 'unavailable' });

    expect(calls).toEqual([
      '/v1/0123456789abcdef0123456789abcdef/stt-test/google-ai-studio/v1beta/interactions',
      '/v1/0123456789abcdef0123456789abcdef/stt-test/openai/audio/transcriptions',
    ]);
  });

  it('treats completed Gemini responses with undefined output_text as empty transcript, and rejects failed/incomplete status', async () => {
    respond = () => Response.json({
      id: 'i-silent',
      model: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      status: 'completed',
      outputs: [],
    });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: ENV })).toEqual({ ok: true, text: '' });

    respond = () => Response.json({
      id: 'i-silent-steps',
      model: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      status: 'completed',
      steps: [],
    });
    expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: ENV })).toEqual({ ok: true, text: '' });

    for (const badStatus of ['failed', 'incomplete', 'in_progress']) {
      respond = () => Response.json({
        id: `i-${badStatus}`,
        model: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
        status: badStatus,
        steps: [{ type: 'model_output', content: [{ type: 'text', text: 'partial' }] }],
      });
      expect(await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: ENV }), badStatus)
        .toEqual({ ok: false, reason: 'provider-failure' });
    }
  });

  it('makes one attempt on a 500 failure and never falls back to another provider after a failed paid call', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fetches = 0;
    respond = () => {
      fetches += 1;
      return Response.json({ error: { message: 'server error' } }, { status: 500, headers: { 'retry-after': '0' } });
    };

    const outcome = await transcribeProviderAudio(CLIP, 'en', { interviewProvider: 'gemini', env: ENV });

    expect(outcome).toEqual({ ok: false, reason: 'provider-failure' });
    expect(fetches).toBe(1);
    expect(captured[0].url).toContain('google-ai-studio');
  });

  it('reports unavailable before any request when no matching STT key or gateway route is configured', async () => {
    expect(providerAudioAvailable({ ...ENV, GEMINI_API_KEY: undefined, OPENAI_API_KEY: undefined })).toBe(false);
    expect(providerAudioAvailable({ ...ENV, CF_AI_GATEWAY_TOKEN: undefined })).toBe(false);
    expect(providerAudioAvailable(ENV)).toBe(true);
    expect(providerAudioAvailable(ENV, 'gemini')).toBe(true);
    expect(providerAudioAvailable(ENV, 'openai')).toBe(true);
    expect(providerAudioAvailable({ ...ENV, GEMINI_API_KEY: undefined }, 'gemini')).toBe(false);
    expect(providerAudioAvailable({ ...ENV, OPENAI_API_KEY: undefined }, 'openai')).toBe(false);
    expect(providerAudioAvailable(ENV, 'claude')).toBe(false);
    expect(providerAudioAvailable(ENV, 'openrouter')).toBe(false);
    expect(await transcribeProviderAudio(CLIP, 'en', { env: { ...ENV, GEMINI_API_KEY: undefined, OPENAI_API_KEY: undefined } }))
      .toEqual({ ok: false, reason: 'unavailable' });
    expect(captured).toEqual([]);
  });
});
