// @vitest-environment node

import { afterEach, describe, it, expect, vi } from 'vitest';
import { encodeWav } from '@/lib/voice/wavClip';
import {
  isAcceptedVoiceClip,
  MAX_VOICE_BYTES,
  transcribeVoiceClip,
  voiceTranscriptionAvailable,
  WORKERS_AI_TRANSCRIPTION_MODEL,
} from '@/lib/transcription/workersAi';
import { WORKER_INVOCATION_ACCESSOR } from '@/lib/runtime/workerInvocation';

// The clip check and the Workers AI adapter. The route's gates (consent,
// admission, holds, the clip refusals) are in api.transcribe.cloudflare.test.ts.

const clip = () => encodeWav(new Float32Array(16_000).map((_, i) => Math.sin(i / 10) * 0.2));
const aiRun = vi.fn();
const runtimeGlobals = globalThis as Record<symbol, unknown>;

function withAiBinding() {
  runtimeGlobals[WORKER_INVOCATION_ACCESSOR] = () => ({ env: { AI: { run: aiRun } }, identity: null, source: 'fetch' });
}

afterEach(() => {
  delete runtimeGlobals[WORKER_INVOCATION_ACCESSOR];
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('voice clips', () => {
  it('accepts only 16 kHz mono 16-bit PCM WAV of at most 60 seconds', () => {
    expect(isAcceptedVoiceClip(clip())).toBe(true);
    expect(isAcceptedVoiceClip(encodeWav(new Float32Array(10), 44_100))).toBe(false);
    expect(isAcceptedVoiceClip(new TextEncoder().encode('RIFF....WAVEnot audio at all, just text'))).toBe(false);
    expect(isAcceptedVoiceClip(encodeWav(new Float32Array(16_000 * 61)))).toBe(false);
    expect(encodeWav(new Float32Array(16_000 * 60)).byteLength).toBe(MAX_VOICE_BYTES);
    const truncated = clip().slice(0, 100);
    expect(isAcceptedVoiceClip(truncated)).toBe(false);
  });
});

describe('Workers AI adapter', () => {
  it('calls the Worker binding once, directly, with the clip and the ISO language', async () => {
    aiRun.mockResolvedValue({ text: '  こんにちは  ' });
    withAiBinding();
    expect(voiceTranscriptionAvailable()).toBe(true);
    expect(await transcribeVoiceClip(clip(), 'zh')).toEqual({ ok: true, text: 'こんにちは' });
    expect(aiRun).toHaveBeenCalledTimes(1);
    const [model, input, options] = aiRun.mock.calls[0];
    expect(model).toBe(WORKERS_AI_TRANSCRIPTION_MODEL);
    expect(input).toMatchObject({ task: 'transcribe', language: 'zh', vad_filter: true });
    expect(typeof input.audio).toBe('string');
    expect(options).toBeUndefined();
  });

  it('a binding failure or an answer without text is a provider failure, tried once', async () => {
    withAiBinding();
    aiRun.mockRejectedValueOnce(new Error('boom'));
    expect(await transcribeVoiceClip(clip(), 'en')).toEqual({ ok: false, reason: 'provider-failure' });
    aiRun.mockResolvedValueOnce({ unexpected: true });
    expect(await transcribeVoiceClip(clip(), 'en')).toEqual({ ok: false, reason: 'provider-failure' });
    expect(aiRun).toHaveBeenCalledTimes(2);
  });

  it('without the binding it is unavailable and makes no request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(voiceTranscriptionAvailable()).toBe(false);
    expect(await transcribeVoiceClip(clip(), 'en')).toEqual({ ok: false, reason: 'unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
