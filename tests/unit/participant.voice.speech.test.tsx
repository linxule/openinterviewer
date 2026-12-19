// Spoken interviewer questions: what is spoken and when, what stops it, and what a
// participant is left with when the browser, the device or the route says no.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { Interview } from '@/components/participant/Interview';
import { localVoiceFor, speechChunks, useInterviewerSpeech } from '@/lib/voice/useInterviewerSpeech';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { participantApi, type ParticipantApi, type SpeakBody, type Unreachable } from '@/services/participantApi';
import { PARTICIPANT_SESSION_HEADER } from '@/services/participantHeaders';
import type { InterviewerVoiceMode } from '@/types';
import {
  conversation,
  HANDLE,
  offered,
  scriptedApi,
  scriptedLink,
  ScriptedSession,
  sessionPage,
} from '@/app/dev/participant/fixtures';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sentence = (length: number, end = '。') => `${'字'.repeat(length - 1)}${end}`;

describe('speechChunks', () => {
  it('keeps short questions whole and packs sentences up to the limit', () => {
    expect(speechChunks('Which part did you notice first? Why that one; and what then!')).toEqual([
      'Which part did you notice first? Why that one; and what then!',
    ]);
    expect(speechChunks('')).toEqual([]);
    expect(speechChunks('  \n ')).toEqual([]);
  });

  it('ends a chunk at Latin and CJK sentence ends, never inside a number or an address', () => {
    expect(speechChunks('Rate it 3.5 out of 5. Why?', 22)).toEqual(['Rate it 3.5 out of 5.', 'Why?']);
    expect(speechChunks('See example.com now. Then go on.', 20)).toEqual(['See example.com now.', 'Then go on.']);
    expect(speechChunks('第一问？第二问！第三问；第四问。', 8)).toEqual(['第一问？第二问！', '第三问；第四问。']);
    expect(speechChunks('One\nTwo', 4)).toEqual(['One', 'Two']);
  });

  it('keeps a closing quote with its sentence', () => {
    expect(speechChunks('He said "Stop." Then left.', 15)).toEqual(['He said "Stop."', 'Then left.']);
    expect(speechChunks('他说「停下。」然后走了。', 7)).toEqual(['他说「停下。」', '然后走了。']);
  });

  it('keeps every chunk within 180 characters of a long question in Latin or CJK, and loses nothing', () => {
    const cjk = Array.from({ length: 10 }, () => sentence(30)).join('');
    const cjkChunks = speechChunks(cjk);
    expect(cjkChunks.map((chunk) => chunk.length)).toEqual([180, 120]);
    expect(cjkChunks.join('')).toBe(cjk);

    const latin = Array.from({ length: 12 }, (_, i) => `Tell me about the ${i + 1}th time it happened to you at work.`).join(' ');
    const latinChunks = speechChunks(latin);
    expect(latinChunks.length).toBeGreaterThan(2);
    for (const chunk of latinChunks) expect(chunk.length).toBeLessThanOrEqual(180);
    expect(latinChunks.join(' ')).toBe(latin);
  });

  it('breaks a sentence with no end inside 180 characters at a space or comma, else at the limit, and never splits a character', () => {
    const run = `${'word '.repeat(80)}end`;
    const chunks = speechChunks(run);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(180);
    expect(chunks.join(' ')).toBe(run);
    expect(chunks.slice(0, -1).every((chunk) => chunk.endsWith('word'))).toBe(true);

    expect(speechChunks('字'.repeat(400)).map((chunk) => chunk.length)).toEqual([180, 180, 40]);
    const emoji = `${'a'.repeat(179)}😀${'b'.repeat(50)}`;
    for (const chunk of speechChunks(emoji)) expect(chunk).not.toMatch(/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/);
  });
});

const voice = (lang: string, localService: boolean, name = `${lang}-${localService}`) =>
  ({ lang, localService, name, default: false, voiceURI: name }) as SpeechSynthesisVoice;

describe('localVoiceFor', () => {
  it('chooses only a voice installed on the device', () => {
    expect(localVoiceFor([voice('en-US', false)], 'en')).toBeNull();
    expect(localVoiceFor([], 'en')).toBeNull();
    expect(localVoiceFor([voice('en-US', false), voice('en-US', true, 'local')], 'en')?.name).toBe('local');
  });

  it('prefers the language\'s own region, then another region of the same language, and never another language', () => {
    expect(localVoiceFor([voice('fr-CA', true), voice('fr-FR', true)], 'fr')?.lang).toBe('fr-FR');
    expect(localVoiceFor([voice('es_MX', true)], 'es')?.lang).toBe('es_MX');
    expect(localVoiceFor([voice('fr-CA', true)], 'fr')?.lang).toBe('fr-CA');
    expect(localVoiceFor([voice('en-US', true), voice('ja-JP', false)], 'ja')).toBeNull();
    expect(localVoiceFor([voice('zh-TW', true)], 'zh')?.lang).toBe('zh-TW');
  });
});

describe('participantApi.speak', () => {
  const answer = (body: BodyInit | null, init: ResponseInit) => vi.fn(async () => new Response(body, init));

  it('asks the page\'s route for one turn under the session handle and returns its audio', async () => {
    const fetch = answer('sound', { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    const reply = await participantApi.speak!(HANDLE, 5, signal) as Extract<SpeakBody, { status: 'audio' }>;
    expect(reply.status).toBe('audio');
    expect(await reply.blob.text()).toBe('sound');

    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe('/p/api/speak');
    expect(init).toMatchObject({ method: 'POST', referrerPolicy: 'no-referrer', body: '{"turnSeq":5}', signal });
    expect(init.headers).toMatchObject({ [PARTICIPANT_SESSION_HEADER]: HANDLE });
  });

  it.each(['not-offered', 'ended', 'not-found', 'limited', 'no-session'])('passes the route\'s %s on', async (status) => {
    vi.stubGlobal('fetch', answer(JSON.stringify({ status }), { status: status === 'limited' ? 429 : 200 }));
    expect(await participantApi.speak!(HANDLE, 1)).toEqual({ status });
  });

  it('is unreachable for anything it does not know, and for a request that fails or is cancelled', async () => {
    vi.stubGlobal('fetch', answer(JSON.stringify({ status: 'surprise' }), { status: 200 }));
    expect(await participantApi.speak!(HANDLE, 1)).toEqual<Unreachable>({ status: 'unreachable' });
    vi.stubGlobal('fetch', answer('<html>', { status: 502 }));
    expect(await participantApi.speak!(HANDLE, 1)).toEqual({ status: 'unreachable' });
    vi.stubGlobal('fetch', answer('sound', { status: 200, headers: { 'Content-Type': 'text/plain' } }));
    expect(await participantApi.speak!(HANDLE, 1)).toEqual({ status: 'unreachable' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); }));
    expect(await participantApi.speak!(HANDLE, 1)).toEqual({ status: 'unreachable' });
  });
});

// ---------- What the browser provides ----------

class FakeAudio {
  static all: FakeAudio[] = [];
  static onPlay: (audio: FakeAudio) => Promise<void> = async () => {};
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(() => FakeAudio.onPlay(this));
  constructor(readonly src: string) { FakeAudio.all.push(this); }
  get last() { return FakeAudio.all.at(-1); }
}

let urls: { made: string[]; revoked: string[] };
function stubAudio() {
  FakeAudio.all = [];
  FakeAudio.onPlay = async () => {};
  urls = { made: [], revoked: [] };
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => { const url = `blob:speech-${urls.made.length + 1}`; urls.made.push(url); return url; }),
    revokeObjectURL: vi.fn((url: string) => { urls.revoked.push(url); }),
  }));
}

const blob = () => new Blob(['sound'], { type: 'audio/mpeg' });
const audio = (): SpeakBody => ({ status: 'audio', blob: blob() });

type Props = { turnSeq: number | null; turnText: string | null };
function provider(speak: ParticipantApi['speak'], initial: Props = { turnSeq: 1, turnText: 'First question?' }, setting: { mode?: InterviewerVoiceMode } = { mode: 'provider' }) {
  return renderHook((props: Props) => useInterviewerSpeech({
    mode: setting.mode, language: 'en', api: { speak }, handle: HANDLE, turnSeq: props.turnSeq, turnText: props.turnText,
  }), { initialProps: initial });
}
const next = async (view: ReturnType<typeof provider>, turnSeq: number, turnText = `Question ${turnSeq}?`) => {
  view.rerender({ turnSeq, turnText });
  await act(async () => {});
};

describe('provider speech', () => {
  beforeEach(stubAudio);

  it('speaks a question as it arrives, by its turn, and not the one already on the page', async () => {
    const speak = vi.fn(async () => audio());
    const view = provider(speak);
    await act(async () => {});
    expect(speak).not.toHaveBeenCalled();
    expect(view.result.current.available).toBe(true);
    expect(view.result.current.speaking).toBe(false);

    await next(view, 3);
    expect(speak).toHaveBeenCalledExactlyOnceWith(HANDLE, 3, expect.any(AbortSignal));
    expect(FakeAudio.all).toHaveLength(1);
    expect(FakeAudio.all[0].play).toHaveBeenCalledOnce();
    expect(view.result.current.speaking).toBe(true);

    await act(async () => FakeAudio.all[0].onended?.());
    expect(view.result.current.speaking).toBe(false);
    expect(urls.revoked).toEqual(urls.made);
  });

  it('counts a question as being spoken from the moment it arrives, before any audio exists', () => {
    const view = provider(() => new Promise(() => {}));
    view.rerender({ turnSeq: 3, turnText: 'Question 3?' });
    expect(view.result.current.speaking).toBe(true);
  });

  it('plays it again from memory, without asking the provider again, and frees each recording it plays', async () => {
    const speak = vi.fn(async () => audio());
    const view = provider(speak);
    await next(view, 3);
    await act(async () => FakeAudio.all[0].onended?.());

    await act(async () => view.result.current.hearAgain());
    await act(async () => FakeAudio.all[1].onended?.());
    await act(async () => view.result.current.hearAgain());
    expect(speak).toHaveBeenCalledOnce();
    expect(FakeAudio.all).toHaveLength(3);
    await act(async () => FakeAudio.all[2].onended?.());
    expect(urls.made).toHaveLength(3);
    expect(urls.revoked.sort()).toEqual([...urls.made].sort());
    expect(new Set(urls.made).size).toBe(3);

    // A newer question is a new request, and what is heard again is that one.
    await next(view, 5);
    expect(speak).toHaveBeenLastCalledWith(HANDLE, 5, expect.any(AbortSignal));
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('stops at once when the participant speaks or types, aborting a request still running', async () => {
    let signal!: AbortSignal;
    let answer!: (body: SpeakBody) => void;
    const speak = vi.fn((_h: string, _s: number, s?: AbortSignal) => { signal = s!; return new Promise<SpeakBody>((resolve) => { answer = resolve; }); });
    const view = provider(speak);
    await next(view, 3);
    expect(view.result.current.speaking).toBe(true);

    act(() => view.result.current.stop());
    expect(signal.aborted).toBe(true);
    expect(view.result.current.speaking).toBe(false);
    await act(async () => answer(audio()));
    expect(FakeAudio.all).toHaveLength(0);
    expect(urls.made).toEqual([]);

    // Playing: the sound pauses and its recording is freed.
    const playing = provider(async () => audio());
    await next(playing, 3);
    expect(FakeAudio.all).toHaveLength(1);
    act(() => playing.result.current.stop());
    expect(FakeAudio.all[0].pause).toHaveBeenCalledOnce();
    expect(urls.revoked).toEqual(urls.made);
    expect(playing.result.current.speaking).toBe(false);
    // It can still be heard on request, from memory.
    await act(async () => playing.result.current.hearAgain());
    expect(FakeAudio.all).toHaveLength(2);
  });

  it('is silent for a muted participant, stops what plays, and speaks the next question after Unmute but not the one missed', async () => {
    const speak = vi.fn(async () => audio());
    const view = provider(speak);
    await next(view, 3);
    act(() => view.result.current.mute());
    expect(view.result.current.muted).toBe(true);
    expect(FakeAudio.all[0].pause).toHaveBeenCalledOnce();

    await next(view, 5);
    expect(speak).toHaveBeenCalledOnce();
    expect(view.result.current.speaking).toBe(false);
    act(() => view.result.current.unmute());
    await act(async () => {});
    expect(speak).toHaveBeenCalledOnce();

    await next(view, 7);
    expect(speak).toHaveBeenCalledTimes(2);
    expect(view.result.current.muted).toBe(false);
  });

  it('leaves Hear it again ready when the browser holds back sound nobody asked for, and exposes fallbackAnnouncement until Hear it again succeeds', async () => {
    const speak = vi.fn(async () => audio());
    FakeAudio.onPlay = async () => { throw new DOMException('play() failed', 'NotAllowedError'); };
    const view = provider(speak);
    await next(view, 3);
    expect(view.result.current.speaking).toBe(false);
    expect(view.result.current.available).toBe(true);
    expect(view.result.current.fallbackAnnouncement).toBe('Question 3?');
    expect(urls.revoked).toEqual(urls.made);

    FakeAudio.onPlay = async () => {};
    await act(async () => view.result.current.hearAgain());
    expect(speak).toHaveBeenCalledOnce();
    expect(FakeAudio.all).toHaveLength(2);
    expect(view.result.current.speaking).toBe(true);
    expect(view.result.current.fallbackAnnouncement).toBeNull();
  });

  it('sets fallbackAnnouncement when automatic speech fails and keeps it null when playback succeeds or a new turn begins', async () => {
    let reply: SpeakBody | Unreachable = { status: 'unreachable' };
    const speak = vi.fn(async () => reply);
    const view = provider(speak);
    await next(view, 3);
    expect(view.result.current.fallbackAnnouncement).toBe('Question 3?');

    reply = audio();
    await next(view, 5);
    expect(view.result.current.fallbackAnnouncement).toBeNull();

    // Playback failure via element.onerror during an automatic turn also populates fallbackAnnouncement.
    await next(view, 7);
    expect(view.result.current.fallbackAnnouncement).toBeNull();
    await act(async () => FakeAudio.all.at(-1)!.onerror?.());
    expect(view.result.current.fallbackAnnouncement).toBe('Question 7?');
  });

  it('offers nothing more once the route says there is no speech for this session', async () => {
    for (const status of ['not-offered', 'ended', 'not-found', 'no-session'] as const) {
      const speak = vi.fn(async (): Promise<SpeakBody> => ({ status }));
      const view = provider(speak);
      await next(view, 3);
      expect(view.result.current.available, status).toBe(false);
      expect(view.result.current.speaking, status).toBe(false);
      act(() => view.result.current.hearAgain());
      await act(async () => {});
      await next(view, 5);
      expect(speak, status).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it('keeps offering it after a limit or a failure, which may pass', async () => {
    for (const reply of [{ status: 'limited' }, { status: 'unreachable' }] as const) {
      const speak = vi.fn(async (): Promise<SpeakBody | Unreachable> => reply);
      const view = provider(speak);
      await next(view, 3);
      expect(view.result.current.available, reply.status).toBe(true);
      expect(view.result.current.speaking, reply.status).toBe(false);
      await act(async () => view.result.current.hearAgain());
      expect(speak, reply.status).toHaveBeenCalledTimes(2);
      view.unmount();
    }
  });

  it('frees what it holds when the page goes', async () => {
    let signal!: AbortSignal;
    const view = provider(vi.fn((_h: string, _s: number, s?: AbortSignal) => { signal = s!; return new Promise<SpeakBody>(() => {}); }));
    await next(view, 3);
    view.unmount();
    expect(signal.aborted).toBe(true);

    const playing = provider(async () => audio());
    await next(playing, 3);
    playing.unmount();
    expect(FakeAudio.all[0].pause).toHaveBeenCalledOnce();
    expect(urls.revoked).toEqual(urls.made);
  });

  it('is absent where the page has no way to ask, or no sound', async () => {
    const view = renderHook(() => useInterviewerSpeech({ mode: 'provider', language: 'en', api: {}, handle: HANDLE, turnSeq: 1, turnText: 'Q?' }));
    await act(async () => {});
    expect(view.result.current.available).toBe(false);

    vi.stubGlobal('Audio', undefined);
    const silent = provider(vi.fn(async () => audio()));
    await next(silent, 3);
    expect(silent.result.current.available).toBe(false);
  });
});

describe('no spoken questions', () => {
  beforeEach(stubAudio);

  it.each([undefined, 'off' as const])('draws nothing and asks for nothing when the study says %s', async (mode) => {
    const speak = vi.fn(async () => audio());
    const view = provider(speak, { turnSeq: 1, turnText: 'Q?' }, { mode });
    await next(view, 3);
    expect(speak).not.toHaveBeenCalled();
    expect(FakeAudio.all).toHaveLength(0);
    expect(view.result.current).toMatchObject({ available: false, speaking: false });
  });
});

// ---------- On this device ----------

class FakeUtterance {
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  voice: SpeechSynthesisVoice | null = null;
  lang = '';
  constructor(readonly text: string) {}
}

function stubSynth(initial: SpeechSynthesisVoice[]) {
  const listeners = new Set<() => void>();
  const queue: FakeUtterance[] = [];
  const synth = {
    voices: initial,
    queue,
    getVoices: () => synth.voices,
    speak: vi.fn((utterance: FakeUtterance) => { queue.push(utterance); }),
    cancel: vi.fn(() => { queue.length = 0; }),
    addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
    loaded: (voices: SpeechSynthesisVoice[]) => { synth.voices = voices; listeners.forEach((listener) => listener()); },
  };
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return synth;
}

function device(initial: Props, language: InterviewLanguage = 'en') {
  const speak = vi.fn(async () => audio());
  const view = renderHook((props: Props) => useInterviewerSpeech({
    mode: 'device', language, api: { speak }, handle: HANDLE, turnSeq: props.turnSeq, turnText: props.turnText,
  }), { initialProps: initial });
  return { ...view, speak };
}

describe('device speech', () => {
  it('fails closed when the only voice for the language is served from the network', async () => {
    const synth = stubSynth([voice('en-US', false), voice('fr-FR', true)]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    expect(view.result.current).toMatchObject({ available: false, speaking: false });

    view.rerender({ turnSeq: 3, turnText: 'A new question? Yes.' });
    await act(async () => view.result.current.hearAgain());
    expect(synth.speak).not.toHaveBeenCalled();
    expect(view.speak).not.toHaveBeenCalled();
  });

  it('offers speech once the browser has loaded a voice installed on the device', async () => {
    const synth = stubSynth([]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    expect(view.result.current.available).toBe(false);

    await act(async () => synth.loaded([voice('en-GB', true, 'Daniel')]));
    expect(view.result.current.available).toBe(true);
  });

  it('is absent where the browser has no speech synthesis', async () => {
    vi.stubGlobal('speechSynthesis', undefined);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    expect(view.result.current.available).toBe(false);
  });

  it('speaks a new question in short pieces with that voice, then is done when the last one ends', async () => {
    const synth = stubSynth([voice('en-US', false), voice('en-US', true, 'Samantha')]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    expect(synth.speak).not.toHaveBeenCalled();

    const long = `${Array.from({ length: 8 }, (_, i) => `This is sentence number ${i + 1} of a long question and it goes on.`).join(' ')}`;
    view.rerender({ turnSeq: 3, turnText: long });
    await act(async () => {});
    const pieces = synth.speak.mock.calls.map(([utterance]) => utterance as unknown as FakeUtterance);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(180);
      expect(piece.voice?.name).toBe('Samantha');
      expect(piece.lang).toBe('en-US');
    }
    expect(pieces.map((piece) => piece.text).join(' ')).toBe(long);
    expect(view.speak).not.toHaveBeenCalled();
    expect(view.result.current.speaking).toBe(true);

    await act(async () => pieces.at(-1)!.onend?.());
    expect(view.result.current.speaking).toBe(false);
  });

  it('speaks Chinese and Japanese questions in pieces cut at CJK sentence ends', async () => {
    const synth = stubSynth([voice('zh-CN', true)]);
    const view = device({ turnSeq: 1, turnText: '问？' }, 'zh');
    await act(async () => {});
    const question = Array.from({ length: 7 }, () => sentence(30, '？')).join('');
    view.rerender({ turnSeq: 3, turnText: question });
    await act(async () => {});
    const pieces = synth.speak.mock.calls.map(([utterance]) => (utterance as unknown as FakeUtterance).text);
    expect(pieces.map((piece) => piece.length)).toEqual([180, 30]);
    expect(pieces.every((piece) => piece.endsWith('？'))).toBe(true);
  });

  it('cancels what is spoken when the participant speaks, types or mutes, and ignores the cancelled pieces\' last words', async () => {
    const synth = stubSynth([voice('en-US', true)]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    view.rerender({ turnSeq: 3, turnText: 'Tell me more. And then?' });
    await act(async () => {});
    const cancelsBefore = synth.cancel.mock.calls.length;
    const [first] = synth.speak.mock.calls.map(([utterance]) => utterance as unknown as FakeUtterance);

    act(() => view.result.current.stop());
    expect(synth.cancel.mock.calls.length).toBeGreaterThan(cancelsBefore);
    expect(view.result.current.speaking).toBe(false);
    await act(async () => first.onerror?.({ error: 'interrupted' }));
    expect(view.result.current.speaking).toBe(false);

    await act(async () => view.result.current.hearAgain());
    expect(view.result.current.speaking).toBe(true);
    act(() => view.result.current.mute());
    expect(view.result.current).toMatchObject({ speaking: false, muted: true });
    const spoken = synth.speak.mock.calls.length;
    view.rerender({ turnSeq: 5, turnText: 'Anything else?' });
    await act(async () => {});
    expect(synth.speak).toHaveBeenCalledTimes(spoken);
  });

  it('leaves the rest of a question unspoken after a piece fails, sets fallbackAnnouncement on automatic turns, and Hear it again stays', async () => {
    const synth = stubSynth([voice('en-US', true)]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    view.rerender({ turnSeq: 3, turnText: 'One. Two.' });
    await act(async () => {});
    const [piece] = synth.speak.mock.calls.map(([utterance]) => utterance as unknown as FakeUtterance);
    await act(async () => piece.onerror?.({ error: 'synthesis-failed' }));
    expect(synth.cancel).toHaveBeenCalled();
    expect(view.result.current).toMatchObject({ speaking: false, available: true, fallbackAnnouncement: 'One. Two.' });
  });

  it('ignores the cancelled utterance error when Hear it again is pressed mid-speech in device mode', async () => {
    const synth = stubSynth([voice('en-US', true)]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    view.rerender({ turnSeq: 3, turnText: 'First question?' });
    await act(async () => {});
    const [firstUtterance] = synth.speak.mock.calls.map(([utterance]) => utterance as unknown as FakeUtterance);

    await act(async () => view.result.current.hearAgain());
    const cancelsAfterReplay = synth.cancel.mock.calls.length;
    const [, secondUtterance] = synth.speak.mock.calls.map(([utterance]) => utterance as unknown as FakeUtterance);
    expect(secondUtterance).toBeDefined();

    // The previous utterance fires `canceled` after the new utterances were queued: it must not cancel the new ones.
    await act(async () => firstUtterance.onerror?.({ error: 'canceled' }));
    expect(synth.cancel).toHaveBeenCalledTimes(cancelsAfterReplay);
    expect(view.result.current.speaking).toBe(true);

    await act(async () => secondUtterance.onend?.());
    expect(view.result.current.speaking).toBe(false);
  });

  it('cancels speech when the page goes', async () => {
    const synth = stubSynth([voice('en-US', true)]);
    const view = device({ turnSeq: 1, turnText: 'Q?' });
    await act(async () => {});
    view.rerender({ turnSeq: 3, turnText: 'Tell me more.' });
    await act(async () => {});
    const before = synth.cancel.mock.calls.length;
    view.unmount();
    expect(synth.cancel.mock.calls.length).toBeGreaterThan(before);
  });
});

// ---------- In the interview ----------

describe('spoken questions in the interview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
    stubAudio();
  });

  const tick = async (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const log = () => screen.getByRole('log');

  async function open(interviewerVoice: 'provider' | 'device' | 'off' | undefined, speak?: ParticipantApi['speak'], page: Partial<ReturnType<typeof sessionPage>> = {}) {
    const session = new ScriptedSession({ ...sessionPage('en'), ...(interviewerVoice ? { interviewerVoice } : {}), ...page }, conversation('en', 3));
    const api: ParticipantApi = { ...scriptedApi(scriptedLink(offered()), session), ...(speak ? { speak } : {}) };
    render(<Interview api={api} handle={HANDLE} />);
    await tick();
    return session;
  }
  const answer = async (text = 'It was clear enough.') => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Your response' }), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await tick();
  };

  it('has no controls and no announcement change when the study has no spoken questions', async () => {
    const speak = vi.fn(async () => audio());
    for (const voiceSetting of [undefined, 'off' as const]) {
      await open(voiceSetting, speak);
      expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
      expect(log()).toHaveAttribute('aria-live', 'polite');
      await answer();
      expect(log()).toHaveAttribute('aria-live', 'polite');
      cleanup();
    }
    expect(speak).not.toHaveBeenCalled();
  });

  it('shows each question in full the moment it arrives, speaks it, and does not announce it a second time', async () => {
    let finish!: (body: SpeakBody) => void;
    const speak = vi.fn(() => new Promise<SpeakBody>((resolve) => { finish = resolve; }));
    const session = await open('provider', speak);
    // The question on the page when it opened is heard on request.
    expect(speak).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Hear it again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
    expect(log()).toHaveAttribute('aria-live', 'polite');

    await answer();
    const reply = session.turns.at(-1)!;
    expect(within(log()).getByText(reply.text)).toBeInTheDocument();
    expect(speak).toHaveBeenCalledExactlyOnceWith(HANDLE, reply.seq, expect.any(AbortSignal));
    expect(log()).toHaveAttribute('aria-live', 'off');

    await act(async () => finish(audio()));
    expect(FakeAudio.all).toHaveLength(1);
    expect(log()).toHaveAttribute('aria-live', 'off');
    await act(async () => FakeAudio.all[0].onended?.());
    expect(log()).toHaveAttribute('aria-live', 'polite');
    expect(within(log()).getByText(reply.text)).toBeInTheDocument();
  });

  it('plays the question again on request, from memory', async () => {
    const speak = vi.fn(async () => audio());
    const session = await open('provider', speak);
    await answer();
    await act(async () => FakeAudio.all[0].onended?.());

    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await tick();
    expect(speak).toHaveBeenCalledOnce();
    expect(FakeAudio.all).toHaveLength(2);
    expect(session.turns.at(-1)!.seq).toBe(5);
  });

  it('stops the question when the participant starts typing', async () => {
    await open('provider', vi.fn(async () => audio()));
    await answer();
    expect(FakeAudio.all[0].pause).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: 'Your response' }), { target: { value: 'W' } });
    expect(FakeAudio.all[0].pause).toHaveBeenCalledOnce();
    expect(log()).toHaveAttribute('aria-live', 'polite');
  });

  it('stops the question before the microphone opens', async () => {
    const order: string[] = [];
    const stream = { getTracks: () => [] };
    class Recorder { state = 'inactive'; mimeType = 'audio/webm'; stream = stream; ondataavailable = null; onstop = null; start() { this.state = 'recording'; } stop() {} }
    vi.stubGlobal('MediaRecorder', Recorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => { order.push('microphone'); return stream; }) },
    });
    await open('provider', vi.fn(async () => audio()), { voice: 'installation' });
    await answer();
    FakeAudio.all[0].pause.mockImplementation(() => { order.push('pause'); });

    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));
    await tick();
    expect(order).toEqual(['pause', 'microphone']);
  });

  it('is silenced by Mute for the rest of the interview, and Unmute brings speech back for the next question', async () => {
    const speak = vi.fn(async () => audio());
    await open('provider', speak);
    await answer();
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(FakeAudio.all[0].pause).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();

    await answer('And another thing.');
    expect(speak).toHaveBeenCalledOnce();
    expect(log()).toHaveAttribute('aria-live', 'polite');

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
    await answer('One more.');
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('keeps the interview as text when the route has no speech for the session', async () => {
    const speak = vi.fn(async (): Promise<SpeakBody> => ({ status: 'not-offered' }));
    const session = await open('provider', speak);
    await answer();
    expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
    expect(within(log()).getByText(session.turns.at(-1)!.text)).toBeInTheDocument();
    expect(log()).toHaveAttribute('aria-live', 'polite');
  });

  it('speaks on the device with no request to the page\'s route, and says nothing about a device with no voice of its own', async () => {
    const synth = stubSynth([voice('en-US', true)]);
    const speak = vi.fn(async () => audio());
    const session = await open('device', speak);
    await answer();
    expect(speak).not.toHaveBeenCalled();
    expect(synth.speak).toHaveBeenCalled();
    expect((synth.speak.mock.calls[0][0] as unknown as FakeUtterance).text).toBe(session.turns.at(-1)!.text);
    cleanup();

    stubSynth([voice('en-US', false)]);
    await open('device', speak);
    expect(screen.queryByRole('button', { name: 'Hear it again' })).toBeNull();
    expect(log()).toHaveAttribute('aria-live', 'polite');
  });

  it('announces the question in a polite sr-only fallback when speech fails or autoplay is blocked, and stays empty when playback succeeds', async () => {
    const fallbackNode = () => document.querySelector('p.sr-only[aria-live="polite"]');
    let nextReply: SpeakBody = audio();
    const speak = vi.fn(async () => nextReply);
    const session = await open('provider', speak);
    expect(fallbackNode()).toHaveTextContent('');

    // Successful playback keeps the fallback empty.
    await answer('First answer.');
    expect(fallbackNode()).toHaveTextContent('');

    // Speech route failure populates the fallback announcement.
    nextReply = { status: 'limited' };
    await answer('Second answer.');
    expect(fallbackNode()).toHaveTextContent(session.turns.at(-1)!.text);

    // Hear it again succeeding clears the fallback announcement.
    nextReply = audio();
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await tick();
    expect(fallbackNode()).toHaveTextContent('');

    // Autoplay rejection on a new turn also populates the fallback announcement.
    FakeAudio.onPlay = async () => { throw new DOMException('Blocked', 'NotAllowedError'); };
    await answer('Third answer.');
    expect(fallbackNode()).toHaveTextContent(session.turns.at(-1)!.text);
  });

  it('stops audio immediately when Send is clicked or Cmd+Enter is pressed after Hear it again', async () => {
    const speak = vi.fn(async () => audio());
    await open('provider', speak);
    await answer();
    await act(async () => FakeAudio.all[0].onended?.());

    const box = screen.getByRole('textbox', { name: 'Your response' });
    fireEvent.change(box, { target: { value: 'Already typed this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await tick();
    expect(FakeAudio.all).toHaveLength(2);
    expect(FakeAudio.all[1].pause).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(FakeAudio.all[1].pause).toHaveBeenCalledOnce();
    await tick();

    // Also on Cmd+Enter after Hear it again.
    await act(async () => FakeAudio.all[2].onended?.());
    fireEvent.change(box, { target: { value: 'Shortcut answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hear it again' }));
    await tick();
    expect(FakeAudio.all).toHaveLength(4);
    expect(FakeAudio.all[3].pause).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(FakeAudio.all[3].pause).toHaveBeenCalledOnce();
    await tick();
  });
});
