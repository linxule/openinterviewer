'use client';

// The interviewer's questions spoken aloud in a practice interview, as the
// study's setting says: 'provider' plays audio the voice service returns for
// each question; 'device' uses the browser's own speech synthesis with a voice
// that runs on this computer, and never a voice the browser fetches from a
// service. Nothing is spoken once `stop` is called or the practice goes away.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { SPEECH_TAGS } from '@/lib/voice/useVoiceInput';
import type { InterviewerVoiceMode } from '@/types';
import type { PracticeSpeech } from './practiceApi';

const synthesis = (): SpeechSynthesis | undefined => (typeof window === 'undefined' ? undefined : window.speechSynthesis);

const tagOf = (voice: SpeechSynthesisVoice) => voice.lang.replace('_', '-').toLowerCase();

/** A voice on this computer for the language: the speech tag's own region first, then any region of the language. */
function localVoice(language: InterviewLanguage): SpeechSynthesisVoice | null {
  const local = (synthesis()?.getVoices() ?? []).filter((voice) => voice.localService === true);
  const tag = SPEECH_TAGS[language].toLowerCase();
  return local.find((voice) => tagOf(voice) === tag)
    ?? local.find((voice) => tagOf(voice).split('-')[0] === language)
    ?? null;
}

// A browser lists its voices some time after the page loads.
function onVoicesChanged(notify: () => void): () => void {
  const synth = synthesis();
  if (!synth || typeof synth.addEventListener !== 'function') return () => undefined;
  synth.addEventListener('voiceschanged', notify);
  return () => synth.removeEventListener('voiceschanged', notify);
}

export interface PracticeSpeechControls {
  /** False where nothing can be spoken: the setting is off, or the browser has no voice of its own for the language. */
  available: boolean;
  muted: boolean;
  /** The last question asked for could not be spoken. */
  failed: boolean;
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
  const [failed, setFailed] = useState(false);
  const mutedNow = useRef(false);
  const shown = useRef(false);
  // Advanced by every stop, so a reply or an error from before it is ignored.
  const generation = useRef(0);
  const playing = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  // The audio of the question last spoken: hearing it again asks the service for nothing.
  const kept = useRef<{ text: string; blob: Blob } | null>(null);
  const deviceVoice = useSyncExternalStore(
    onVoicesChanged,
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
    if (mode === 'device') synthesis()?.cancel();
  }, [mode]);

  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      stop();
    };
  }, [stop]);

  const speakAgain = useCallback((text: string) => {
    // A reply that arrives after the practice was left is not spoken.
    if (!shown.current) return;
    stop();
    setFailed(false);
    const mine = generation.current;
    const fail = () => { if (generation.current === mine) setFailed(true); };

    if (mode === 'device') {
      const voice = localVoice(language);
      const synth = synthesis();
      if (!voice || !synth) return;
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.onerror = (event) => { if (event.error !== 'canceled' && event.error !== 'interrupted') fail(); };
      synth.speak(utterance);
      return;
    }
    if (mode !== 'provider') return;

    // With the audio already here, play() runs inside the press that asked for it, which some browsers require.
    const play = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      const done = () => {
        if (playing.current?.audio !== audio) return;
        URL.revokeObjectURL(url);
        playing.current = null;
      };
      playing.current = { audio, url };
      audio.addEventListener('ended', done);
      audio.play().catch((error: unknown) => {
        if (generation.current !== mine) return;
        done();
        // A browser that refused to start it can play the same audio on a press; audio it cannot play is asked for again.
        if (!(error instanceof DOMException && error.name === 'NotAllowedError')) kept.current = null;
        setFailed(true);
      });
    };

    if (kept.current?.text === text) return play(kept.current.blob);
    void request(text).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.status !== 'audio') return fail();
      kept.current = { text, blob: reply.blob };
      play(reply.blob);
    }, fail);
  }, [language, mode, request, stop]);

  const speakNew = useCallback((text: string) => {
    if (!mutedNow.current) speakAgain(text);
  }, [speakAgain]);

  const toggleMuted = useCallback(() => {
    mutedNow.current = !mutedNow.current;
    setMuted(mutedNow.current);
    if (mutedNow.current) stop();
  }, [stop]);

  return {
    available: mode === 'provider' || (mode === 'device' && deviceVoice !== null),
    muted,
    failed,
    speakNew,
    speakAgain,
    toggleMuted,
    stop,
  };
}
