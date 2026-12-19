'use client';

// Pure browser-local SpeechSynthesis helpers shared between participant spoken
// questions (`useInterviewerSpeech`) and researcher rehearsal (`usePracticeSpeech`).
// Selects only voices with `localService === true` (never remote voices) and
// splits long Latin/CJK text at sentence boundaries within Chrome's ~15s limit.

import type { InterviewLanguage } from '@/lib/i18n/languages';
import { SPEECH_TAGS } from './useVoiceInput';

/** Chrome on desktop stops an utterance that runs past about fifteen seconds; sentences stay far inside that. */
const CHUNK_CHARS = 180;
const SENTENCE_END = '。！？；';
const CLOSERS = '"\'”’)]」』）';
const SOFT_BREAK = /[\s,，、:：]/;

const tagOf = (lang: string) => lang.replace('_', '-').toLowerCase();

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

export function browserSpeechSynthesis(): SpeechSynthesis | undefined {
  if (typeof window === 'undefined' || typeof SpeechSynthesisUtterance !== 'function') return undefined;
  return window.speechSynthesis;
}

/** Subscribes to asynchronous browser voice-list updates. */
export function subscribeSpeechVoices(notify: () => void): () => void {
  const synth = browserSpeechSynthesis();
  if (!synth || typeof synth.addEventListener !== 'function') return () => undefined;
  synth.addEventListener('voiceschanged', notify);
  return () => synth.removeEventListener?.('voiceschanged', notify);
}

/** Speaks `text` in bounded utterances with `voice`, notifying `onEnd` after the final chunk. */
export function speakLocalChunks(
  synth: SpeechSynthesis,
  voice: SpeechSynthesisVoice,
  text: string,
  handlers: { onEnd?: () => void; onError?: (event: SpeechSynthesisErrorEvent) => void } = {},
): void {
  const chunks = speechChunks(text);
  if (chunks.length === 0) {
    handlers.onEnd?.();
    return;
  }
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    if (index === chunks.length - 1 && handlers.onEnd) utterance.onend = handlers.onEnd;
    if (handlers.onError) utterance.onerror = handlers.onError;
    synth.speak(utterance);
  });
}
