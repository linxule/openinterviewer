'use client';

// The interviewer's questions spoken aloud in a practice interview, as the
// study's setting says: 'provider' plays audio the voice service returns for
// each question; 'device' uses the browser's own speech synthesis with a voice
// that runs on this computer, and never a voice the browser fetches from a
// service. Nothing is spoken once `stop` is called or the practice goes away.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import {
  browserSpeechSynthesis,
  localVoiceFor,
  speakLocalChunks,
  subscribeSpeechVoices,
} from '@/lib/voice/localSpeech';
import type { InterviewerVoiceMode } from '@/types';
import type { PracticeSpeech } from './practiceApi';

const localVoice = (language: InterviewLanguage): SpeechSynthesisVoice | null =>
  localVoiceFor(browserSpeechSynthesis()?.getVoices() ?? [], language);

export interface PracticeSpeechControls {
  /** False where nothing can be spoken: the setting is off, or the browser has no voice of its own for the language. */
  available: boolean;
  muted: boolean;
  /** A question is being fetched or spoken: the page does not read it out a second time. */
  speaking: boolean;
  /** The last question asked for could not be spoken. */
  failed: boolean;
  /** Text for a polite live region when automatic playback of a new turn fails or is blocked. */
  fallbackAnnouncement: string | null;
  /** A question as it arrives: spoken unless muted. */
  speakNew: (text: string) => void;
  /** A question the person asks to hear: spoken whether or not new questions are muted. */
  speakAgain: (text: string) => void;
  toggleMuted: () => void;
  stop: () => void;
}

export function usePracticeSpeech({ mode, language, request }: {
  mode: InterviewerVoiceMode;
  language: InterviewLanguage;
  /** One question as audio from the voice service ('provider'). */
  request: (text: string) => Promise<PracticeSpeech>;
}): PracticeSpeechControls {
  const [muted, setMuted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fallbackAnnouncement, setFallbackAnnouncement] = useState<string | null>(null);
  const mutedNow = useRef(false);
  const shown = useRef(false);
  // Advanced by every stop, so a reply or an error from before it is ignored.
  const generation = useRef(0);
  const playing = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  // The audio of the question last spoken: hearing it again asks the service for nothing.
  const kept = useRef<{ text: string; blob: Blob } | null>(null);
  const deviceVoice = useSyncExternalStore(
    subscribeSpeechVoices,
    () => (mode === 'device' ? localVoice(language)?.voiceURI ?? null : null),
    () => null,
  );

  const stop = useCallback(() => {
    generation.current += 1;
    const current = playing.current;
    if (current) {
      current.audio.pause();
      URL.revokeObjectURL(current.url);
      playing.current = null;
    }
    setSpeaking(false);
    if (mode === 'device') browserSpeechSynthesis()?.cancel();
  }, [mode]);

  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      stop();
    };
  }, [stop]);

  const start = useCallback((text: string, automatic: boolean) => {
    // A reply that arrives after the practice was left is not spoken.
    if (!shown.current) return;
    stop();
    setFailed(false);
    if (automatic) setFallbackAnnouncement(null);
    const mine = generation.current;
    const fail = () => {
      if (generation.current !== mine) return;
      setSpeaking(false);
      setFailed(true);
      if (automatic) setFallbackAnnouncement(text);
    };

    if (mode === 'device') {
      const voice = localVoice(language);
      const synth = browserSpeechSynthesis();
      if (!voice || !synth) return;
      setSpeaking(true);
      if (!automatic) setFallbackAnnouncement(null);
      speakLocalChunks(synth, voice, text, {
        onEnd: () => { if (generation.current === mine) setSpeaking(false); },
        onError: (event) => { if (event.error !== 'canceled' && event.error !== 'interrupted') fail(); },
      });
      return;
    }
    if (mode !== 'provider') return;

    setSpeaking(true);

    // With the audio already here, play() runs inside the press that asked for it, which some browsers require.
    const play = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      const done = () => {
        if (playing.current?.audio !== audio) return;
        URL.revokeObjectURL(url);
        playing.current = null;
        if (generation.current === mine) setSpeaking(false);
      };
      playing.current = { audio, url };
      audio.addEventListener('ended', done);
      audio.addEventListener('error', () => {
        if (generation.current !== mine) return;
        done();
        kept.current = null;
        setFailed(true);
        if (automatic) setFallbackAnnouncement(text);
      });
      audio.play().then(
        () => {
          if (generation.current === mine && !automatic) setFallbackAnnouncement(null);
        },
        (error: unknown) => {
          if (generation.current !== mine) return;
          done();
          // A browser that refused to start it can play the same audio on a press; audio it cannot play is asked for again.
          if (!(error instanceof DOMException && error.name === 'NotAllowedError')) kept.current = null;
          setFailed(true);
          if (automatic) setFallbackAnnouncement(text);
        },
      );
    };

    if (kept.current?.text === text) return play(kept.current.blob);
    void request(text).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.status !== 'audio') return fail();
      kept.current = { text, blob: reply.blob };
      play(reply.blob);
    }, fail);
  }, [language, mode, request, stop]);

  const speakAgain = useCallback((text: string) => {
    start(text, false);
  }, [start]);

  const speakNew = useCallback((text: string) => {
    setFallbackAnnouncement(null);
    if (!mutedNow.current) start(text, true);
  }, [start]);

  const toggleMuted = useCallback(() => {
    mutedNow.current = !mutedNow.current;
    setMuted(mutedNow.current);
    if (mutedNow.current) stop();
  }, [stop]);

  return {
    available: mode === 'provider' || (mode === 'device' && deviceVoice !== null),
    muted,
    speaking,
    failed,
    fallbackAnnouncement,
    speakNew,
    speakAgain,
    toggleMuted,
    stop,
  };
}
