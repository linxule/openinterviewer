// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import {
  buildOpenAIAudioChatRequest,
  DEFAULT_OPENAI_MODEL,
  OPENAI_AUDIO_CHAT_MODEL,
  parseCliArgs,
  parseOpenAIAudioChatResponse,
  transcribeWithOpenAI,
  USAGE,
} from '../../scripts/transcribe-import.mjs';

describe('transcribe-import.mjs gpt-audio-1.5 OpenAI audio path', () => {
  it('documents the February 26, 2027 gpt-4o-transcribe-diarize sunset and gpt-audio-1.5 alternative in --help', () => {
    expect(USAGE).toContain('gpt-4o-transcribe-diarize');
    expect(USAGE).toContain('February 26, 2027');
    expect(USAGE).toContain('2027-02-26');
    expect(USAGE).toContain('gpt-audio-1.5');
  });

  it('parses --provider openai --model gpt-audio-1.5 while keeping gpt-4o-transcribe-diarize the default', () => {
    const explicit = parseCliArgs(
      ['field.wav', '--provider', 'openai', '--model', OPENAI_AUDIO_CHAT_MODEL, '--dry-run'],
      { OPENAI_API_KEY: 'sk-test' },
    );
    expect(explicit).toMatchObject({ provider: 'openai', model: 'gpt-audio-1.5', audioMimeType: 'audio/wav' });

    const defaultModel = parseCliArgs(['field.m4a', '--provider', 'openai', '--dry-run'], { OPENAI_API_KEY: 'sk-test' });
    expect(defaultModel).toMatchObject({ provider: 'openai', model: DEFAULT_OPENAI_MODEL });
  });

  it('builds chat completions with input_audio WAV/MP3 and JSON output instructions, refusing other containers', () => {
    const wavReq = buildOpenAIAudioChatRequest({
      base64Audio: 'UklGRg==', mimeType: 'audio/wav', model: 'gpt-audio-1.5', language: 'zh',
    });
    expect(wavReq).toMatchObject({
      model: 'gpt-audio-1.5',
      store: false,
      modalities: ['text'],
      response_format: { type: 'json_object' },
    });
    type Part = { type: string; text?: string; input_audio?: { data: string; format: string } };
    const userContent = wavReq.messages[1].content as Part[];
    expect(userContent[0].type).toBe('text');
    expect(userContent[0].text).toContain('zh');
    expect(userContent[0].text).toContain('JSON');
    expect(userContent[1]).toEqual({ type: 'input_audio', input_audio: { data: 'UklGRg==', format: 'wav' } });

    const mp3Req = buildOpenAIAudioChatRequest({ base64Audio: 'SUQz', mimeType: 'audio/mpeg' });
    const mp3Parts = mp3Req.messages[1].content as Part[];
    expect(mp3Parts[1].input_audio?.format).toBe('mp3');

    expect(() => buildOpenAIAudioChatRequest({ base64Audio: 'AAAA', mimeType: 'audio/mp4' })).toThrow(/WAV or MP3/);
  });

  it('transcribeWithOpenAI routes gpt-audio-1.5 through chat.completions.create, not audio.transcriptions, and parses turns', async () => {
    const chatCreate = vi.fn(async (_body: Record<string, unknown>) => ({
      model: 'gpt-audio-1.5-2026-12-01',
      choices: [{
        message: {
          role: 'assistant',
          content: JSON.stringify({
            turns: [
              { speaker: 'Speaker 1', timestamp: '00:00', text: 'Tell me about your team.' },
              { speaker: 'Speaker 2', timestamp: '00:06', text: 'We are twelve people.' },
            ],
          }),
        },
      }],
    }));
    const transcribeCreate = vi.fn();
    const toFileImpl = vi.fn();
    const audioBytes = Buffer.from('synthetic wav audio bytes');

    const result = await transcribeWithOpenAI({
      audioPath: '/tmp/interview.wav',
      mimeType: 'audio/wav',
      audioBytes,
      model: 'gpt-audio-1.5',
      language: 'en',
      client: {
        chat: { completions: { create: chatCreate } },
        audio: { transcriptions: { create: transcribeCreate } },
      },
      toFileImpl,
    });

    expect(chatCreate).toHaveBeenCalledTimes(1);
    expect(transcribeCreate).not.toHaveBeenCalled();
    expect(toFileImpl).not.toHaveBeenCalled();
    const sent = chatCreate.mock.calls[0][0] as {
      model: string;
      messages: Array<{ content: Array<{ input_audio?: { data: string; format: string } }> }>;
    };
    expect(sent.model).toBe('gpt-audio-1.5');
    expect(sent.messages[1].content[1].input_audio).toEqual({
      data: audioBytes.toString('base64'),
      format: 'wav',
    });
    expect(result).toMatchObject({
      provider: 'openai',
      requestedModel: 'gpt-audio-1.5',
      servedModel: 'gpt-audio-1.5-2026-12-01',
    });
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toMatchObject({ speaker: 'Speaker 1', text: 'Tell me about your team.', offsetMs: 0 });
    expect(result.segments[1]).toMatchObject({ speaker: 'Speaker 2', text: 'We are twelve people.', offsetMs: 6_000 });
  });

  it('parseOpenAIAudioChatResponse handles fenced JSON and rejects missing turns or non-array choices', () => {
    const fenced = parseOpenAIAudioChatResponse({
      choices: [{ message: { content: '```json\n{"turns":[{"speaker":"A","timestamp":"00:01","text":"Hi"}]}\n```' } }],
    });
    expect(fenced).toHaveLength(1);
    expect(fenced[0]).toMatchObject({ speaker: 'A', text: 'Hi', offsetMs: 1_000 });

    expect(() => parseOpenAIAudioChatResponse({})).toThrow(/choices/);
    expect(() => parseOpenAIAudioChatResponse({ choices: [{ message: { content: '{"turns":[]}' } }] })).toThrow();
  });
});
