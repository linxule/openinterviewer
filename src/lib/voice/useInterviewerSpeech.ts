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
import {
  browserSpeechSynthesis,
  localVoiceFor,
  speakLocalChunks,
  speechChunks,
  subscribeSpeechVoices,
} from './localSpeech';

export { localVoiceFor, speechChunks };

/** The route says the version offers no speech, or the session is over: asking again cannot change that. */
const PERMANENT = ['not-offered', 'ended', 'not-found', 'no-session'];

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
  const [fallbackAnnouncement, setFallbackAnnouncement] = useState<string | null>(null);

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
    const synth = mode === 'device' ? browserSpeechSynthesis() : undefined;
    if (!synth) {
      setVoice(null);
      return;
    }
    const read = () => setVoice(localVoiceFor(synth.getVoices(), language));
    read();
    return subscribeSpeechVoices(read);
  }, [mode, language]);

  const play = useCallback((seq: number, text: string, automatic = false) => {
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
      const synth = browserSpeechSynthesis();
      if (!synth || !deviceVoice) return;
      current = { stop: () => { live = false; synth.cancel(); } };
      playback.current = current;
      setPlaying(true);
      if (!automatic) setFallbackAnnouncement(null);
      synth.cancel();
      speakLocalChunks(synth, deviceVoice, text, {
        onEnd: settle,
        onError: (event) => {
          if (!live || event.error === 'canceled' || event.error === 'interrupted') return;
          if (automatic) setFallbackAnnouncement(text);
          settle();
          synth.cancel();
        },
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
        let reply: Awaited<ReturnType<NonNullable<ParticipantApi['speak']>>>;
        try {
          reply = await (speechApi.speak?.(sessionHandle, seq, controller.signal) ?? Promise.resolve({ status: 'unreachable' as const }));
        } catch {
          if (!live) return;
          if (automatic) setFallbackAnnouncement(text);
          settle();
          return;
        }
        if (!live) return;
        if (reply.status !== 'audio') {
          if (PERMANENT.includes(reply.status)) setRefused(true);
          if (automatic) setFallbackAnnouncement(text);
          settle();
          return;
        }
        blob = reply.blob;
        audio.current = { seq, blob };
      }
      url = URL.createObjectURL(blob);
      element = new Audio(url);
      element.onended = () => { release(); settle(); };
      element.onerror = () => {
        if (!live) return;
        if (automatic) setFallbackAnnouncement(text);
        release();
        settle();
      };
      try {
        await element.play();
        if (live && !automatic) setFallbackAnnouncement(null);
      } catch {
        // The browser held back sound nobody asked for (mobile Safari): Hear it again, pressed, plays it.
        if (!live) return;
        if (automatic) setFallbackAnnouncement(text);
        release();
        settle();
      }
    })();
  }, [halt, markHandled, mode]);

  useEffect(() => {
    setFallbackAnnouncement(null);
  }, [turnSeq]);

  // The newest question is spoken as it arrives, unless the participant has muted.
  useEffect(() => {
    if (!ready || turnSeq === null || turnText === null) return;
    if (turnSeq === openedWith || started.current === turnSeq || handledSeq.current === turnSeq) return;
    started.current = turnSeq;
    if (muted) markHandled(turnSeq);
    else play(turnSeq, turnText, true);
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
    /** Text for a polite live region when automatic playback of a new turn fails or is blocked. */
    fallbackAnnouncement,
    muted,
    hearAgain,
    mute,
    unmute,
    stop,
  };
}
