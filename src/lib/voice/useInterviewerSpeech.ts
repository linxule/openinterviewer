'use client';

// Spoken interviewer questions (study setting interviewerVoice). 'provider'
// asks the page's speech route for the question's audio and plays it; 'device'
// speaks it with a voice installed on this device and never with a remote one.
// The question is always on the page as text; speech only adds to it, and a
// participant stops it by speaking, typing, muting or leaving.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { ParticipantApi } from '@/services/participantApi';
import type { InterviewerVoiceMode } from '@/types';
import { SPEECH_TAGS } from './useVoiceInput';

/** Chrome on desktop stops an utterance that runs past about fifteen seconds; sentences stay far inside that. */
const CHUNK_CHARS = 180;
const SENTENCE_END = '。！？；';
const CLOSERS = '"\'”’)]」』）';
const SOFT_BREAK = /[\s,，、:：]/;
/** The route says the version offers no speech, or the session is over: asking again cannot change that. */
const PERMANENT = ['not-offered', 'ended', 'not-found', 'no-session'];

/**
 * Splits a question into pieces of about `max` characters at sentence ends
 * (Latin `.!?;` before a space or the end, CJK `。！？；`, and line breaks),
 * so each utterance is short. A sentence longer than `max` breaks at its last
 * space or comma before `max`, or at `max`.
 */
export function speechChunks(text: string, max = CHUNK_CHARS): string[] {
  const sentences: string[] = [];
  let sentence = '';
  /** An end mark has been seen; only closing quotes and brackets may still belong to the sentence. */
  let closing = false;
  const chars = [...text.replace(/\r\n?/g, '\n')];
  /** The first character after `index` that is not a closing quote or bracket. */
  const after = (index: number) => {
    let at = index + 1;
    while (at < chars.length && CLOSERS.includes(chars[at])) at += 1;
    return chars[at];
  };
  chars.forEach((char, index) => {
    sentence += char;
    const next = chars[index + 1];
    const following = after(index);
    if (char === '\n' || SENTENCE_END.includes(char) || ('.!?;'.includes(char) && (following === undefined || /\s/.test(following)))) {
      closing = true;
    }
    if (closing && (next === undefined || !CLOSERS.includes(next))) {
      sentences.push(sentence);
      sentence = '';
      closing = false;
    }
  });
  if (sentence) sentences.push(sentence);

  const chunks: string[] = [];
  let chunk = '';
  const flush = () => {
    if (chunk.trim()) chunks.push(chunk.trim());
    chunk = '';
  };
  for (let piece of sentences) {
    while (piece.length > max) {
      let cut = max;
      while (cut > max / 2 && !SOFT_BREAK.test(piece[cut - 1] ?? '')) cut -= 1;
      if (cut <= max / 2) cut = max;
      // Never split a surrogate pair.
      if (/[\uD800-\uDBFF]/.test(piece[cut - 1] ?? '')) cut -= 1;
      flush();
      chunks.push(piece.slice(0, cut).trim());
      piece = piece.slice(cut);
    }
    if (chunk.length + piece.length > max) flush();
    chunk += piece;
  }
  flush();
  return chunks.filter(Boolean);
}

const tagOf = (lang: string) => lang.replace('_', '-').toLowerCase();

/**
 * A voice installed on this device for the language: its exact speech tag, or
 * another region of the same language. A voice that is served from the network
 * (`localService` false) is never chosen; with none, speech is not offered.
 */
export function localVoiceFor(voices: readonly SpeechSynthesisVoice[], language: InterviewLanguage): SpeechSynthesisVoice | null {
  const wanted = tagOf(SPEECH_TAGS[language]);
  const local = voices.filter((voice) => voice.localService === true);
  return local.find((voice) => tagOf(voice.lang) === wanted)
    ?? local.find((voice) => tagOf(voice.lang).split('-')[0] === wanted.split('-')[0])
    ?? null;
}

type Playback = { stop: () => void };

export function useInterviewerSpeech(options: {
  mode: InterviewerVoiceMode | undefined;
  language: InterviewLanguage;
  api: Pick<ParticipantApi, 'speak'>;
  /** The session the speech route answers for. */
  handle: string;
  /** The interviewer's newest question: spoken when it arrives, again on request. Null before the first. */
  turnSeq: number | null;
  turnText: string | null;
}) {
  const { mode, language, api, handle, turnSeq, turnText } = options;
  const active = mode === 'provider' || mode === 'device';

  const [supported, setSupported] = useState(false);
  const [voice, setVoice] = useState<SpeechSynthesisVoice | null>(null);
  const [refused, setRefused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [playing, setPlaying] = useState(false);
  /** The newest question whose speech has ended, failed, been stopped or been declined. */
  const [handled, setHandled] = useState<number | null>(null);

  const playback = useRef<Playback | null>(null);
  const audio = useRef<{ seq: number; blob: Blob } | null>(null);
  const handledSeq = useRef<number | null>(null);
  const started = useRef<number | null>(null);
  /** A question already on the page when it opened is heard on request, never on its own. */
  const [openedWith] = useState(turnSeq);
  const ready = active && !refused && (mode === 'device' ? voice !== null : supported);
  const latest = useRef({ seq: turnSeq, text: turnText, voice, api, handle, ready });
  useEffect(() => {
    latest.current = { seq: turnSeq, text: turnText, voice, api, handle, ready };
  });

  const markHandled = useCallback((seq: number | null) => {
    handledSeq.current = seq;
    setHandled(seq);
  }, []);

  const halt = useCallback(() => {
    playback.current?.stop();
    playback.current = null;
    setPlaying(false);
  }, []);

  // Feature detection runs after mount so the server and first client render agree.
  useEffect(() => {
    setSupported(mode === 'provider'
      && typeof api.speak === 'function'
      && typeof Audio === 'function'
      && typeof URL.createObjectURL === 'function');
  }, [mode, api]);

  // A device voice is found among the local ones, and again when the browser finishes loading its list.
  useEffect(() => {
    const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis;
    if (mode !== 'device' || !synth || typeof SpeechSynthesisUtterance !== 'function') {
      setVoice(null);
      return;
    }
    const read = () => setVoice(localVoiceFor(synth.getVoices(), language));
    read();
    synth.addEventListener?.('voiceschanged', read);
    return () => synth.removeEventListener?.('voiceschanged', read);
  }, [mode, language]);

  const play = useCallback((seq: number, text: string) => {
    halt();
    const { api: speechApi, handle: sessionHandle, voice: deviceVoice } = latest.current;
    let live = true;
    const settle = () => {
      if (!live) return;
      live = false;
      if (playback.current === current) playback.current = null;
      setPlaying(false);
      markHandled(seq);
    };

    let current: Playback;
    if (mode === 'device') {
      const synth = window.speechSynthesis;
      if (!deviceVoice) return;
      current = { stop: () => { live = false; synth.cancel(); } };
      playback.current = current;
      setPlaying(true);
      synth.cancel();
      const chunks = speechChunks(text);
      chunks.forEach((chunk, index) => {
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.voice = deviceVoice;
        utterance.lang = deviceVoice.lang;
        if (index === chunks.length - 1) utterance.onend = settle;
        utterance.onerror = () => {
          settle();
          synth.cancel();
        };
        synth.speak(utterance);
      });
      return;
    }

    const controller = new AbortController();
    let element: HTMLAudioElement | null = null;
    let url: string | null = null;
    const release = () => {
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    current = {
      stop: () => {
        live = false;
        controller.abort();
        element?.pause();
        release();
      },
    };
    playback.current = current;
    setPlaying(true);
    void (async () => {
      let blob = audio.current?.seq === seq ? audio.current.blob : null;
      if (!blob) {
        const reply = await (speechApi.speak?.(sessionHandle, seq, controller.signal) ?? Promise.resolve({ status: 'unreachable' as const }));
        if (!live) return;
        if (reply.status !== 'audio') {
          if (PERMANENT.includes(reply.status)) setRefused(true);
          settle();
          return;
        }
        blob = reply.blob;
        audio.current = { seq, blob };
      }
      url = URL.createObjectURL(blob);
      element = new Audio(url);
      element.onended = () => { release(); settle(); };
      element.onerror = () => { release(); settle(); };
      try {
        await element.play();
      } catch {
        // The browser held back sound nobody asked for (mobile Safari): Hear it again, pressed, plays it.
        release();
        settle();
      }
    })();
  }, [halt, markHandled, mode]);

  // The newest question is spoken as it arrives, unless the participant has muted.
  useEffect(() => {
    if (!ready || turnSeq === null || turnText === null) return;
    if (turnSeq === openedWith || started.current === turnSeq || handledSeq.current === turnSeq) return;
    started.current = turnSeq;
    if (muted) markHandled(turnSeq);
    else play(turnSeq, turnText);
  }, [ready, turnSeq, turnText, muted, openedWith, play, markHandled]);

  useEffect(() => () => {
    playback.current?.stop();
    playback.current = null;
  }, []);

  /** The participant is about to speak or is typing: what is playing stops, and this question is not spoken later. */
  const stop = useCallback(() => {
    const { seq } = latest.current;
    if (!playback.current && handledSeq.current === seq) return;
    halt();
    markHandled(seq);
  }, [halt, markHandled]);

  const hearAgain = useCallback(() => {
    const { seq, text, ready: offered } = latest.current;
    if (offered && seq !== null && text !== null) play(seq, text);
  }, [play]);

  const mute = useCallback(() => {
    setMuted(true);
    stop();
  }, [stop]);
  const unmute = useCallback(() => setMuted(false), []);

  const waiting = ready && !muted && turnSeq !== null && turnSeq !== openedWith && handled !== turnSeq;
  return {
    /** The controls are drawn only when speech can be offered for a question on the page. */
    available: ready && turnSeq !== null,
    /** A question is being fetched, spoken, or about to be: the page does not read it out a second time. */
    speaking: playing || waiting,
    muted,
    hearAgain,
    mute,
    unmute,
    stop,
  };
}
