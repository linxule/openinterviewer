// Provider speech-to-text for `voice: 'provider'`: a 16 kHz mono WAV clip sent
// once to Google Gemini (gemini-3.5-transcribe) or OpenAI (gpt-transcribe)
// exclusively through the installation's Cloudflare AI Gateway with the exact
// six cf-aig-* headers and no retries. Audio and transcript are never stored or
// logged here; `'installation'` voice uses Workers AI (`workersAi.ts`) instead.

import { GoogleGenAI } from '@google/genai';
import OpenAI, { toFile } from 'openai';
import type { AIProviderType } from '@/types';
import { LANGUAGE_ENGLISH_NAMES, LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import { PROVIDER_KEY_NAMES } from '@/lib/providerRegistry';
import { logProviderFailure, ProviderTimeoutError, withProviderDeadline } from '@/lib/providerErrors';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { gatewayFetch, providerEndpoint, resolveProviderRoute, type ProviderRoute } from '@/lib/providers/endpoint';
import type { TranscriptionOutcome } from './workersAi';

export const DEFAULT_GEMINI_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const DEFAULT_OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe';
export const PROVIDER_TRANSCRIBE_DEADLINE_MS = 30_000;

export const ISO_639_1: Record<InterviewLanguage, string> = {
  en: LANGUAGE_TAGS.en.split('-')[0],
  zh: LANGUAGE_TAGS.zh.split('-')[0],
  fr: LANGUAGE_TAGS.fr.split('-')[0],
  ja: LANGUAGE_TAGS.ja.split('-')[0],
  ko: LANGUAGE_TAGS.ko.split('-')[0],
  es: LANGUAGE_TAGS.es.split('-')[0],
};

export type ProviderAudioKeys = {
  geminiApiKey?: string | null;
  openaiApiKey?: string | null;
  route?: ProviderRoute;
};

type TranscriptionBackend =
  | { ok: true; provider: 'gemini' | 'openai'; apiKey: string }
  | { ok: false; reason: 'unavailable' };

function nonEmptyKey(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function resolveTranscriptionBackend(
  interviewProvider: AIProviderType | undefined,
  keys: Pick<ProviderAudioKeys, 'geminiApiKey' | 'openaiApiKey'>,
): TranscriptionBackend {
  const geminiKey = nonEmptyKey(keys.geminiApiKey);
  const openaiKey = nonEmptyKey(keys.openaiApiKey);
  if (interviewProvider === 'gemini' && geminiKey) return { ok: true, provider: 'gemini', apiKey: geminiKey };
  if (interviewProvider === 'openai' && openaiKey) return { ok: true, provider: 'openai', apiKey: openaiKey };
  return { ok: false, reason: 'unavailable' };
}

export function providerAudioKeysFromEnv(env?: WorkerEnv): ProviderAudioKeys {
  const invocation = currentWorkerInvocation();
  const source = env ?? invocation?.env ?? (process.env as WorkerEnv);
  const inWorker = invocation !== null;
  const secret = (name: string): string | null => {
    const raw = source[name] ?? (inWorker ? undefined : process.env[name]);
    return nonEmptyKey(typeof raw === 'string' ? raw : null);
  };
  const route = resolveProviderRoute(inWorker ? source : { ...process.env, ...source });
  return {
    geminiApiKey: secret(PROVIDER_KEY_NAMES.gemini),
    openaiApiKey: secret(PROVIDER_KEY_NAMES.openai),
    ...(route.ok ? { route: route.route } : {}),
  };
}

/** Whether a gateway route and a provider STT key usable for `interviewProvider` are configured. */
export function providerAudioAvailable(env?: WorkerEnv, interviewProvider?: AIProviderType): boolean {
  const keys = providerAudioKeysFromEnv(env);
  if (!keys.route) return false;
  if (interviewProvider === undefined) {
    return Boolean(nonEmptyKey(keys.geminiApiKey) || nonEmptyKey(keys.openaiApiKey));
  }
  return resolveTranscriptionBackend(interviewProvider, keys).ok;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function transcriptionInstruction(language: InterviewLanguage): string {
  return `Transcribe this audio clip verbatim in ${LANGUAGE_ENGLISH_NAMES[language]} (ISO 639-1 "${ISO_639_1[language]}"). Output only the spoken words in their original spoken form, with no commentary, translation, labels, or quotation marks. If nobody speaks, output an empty string.`;
}

async function transcribeWithGemini(
  wavBase64: string,
  language: InterviewLanguage,
  apiKey: string,
  route: ProviderRoute,
  signal: AbortSignal,
): Promise<TranscriptionOutcome> {
  const endpoint = providerEndpoint('gemini', route);
  const ai = new GoogleGenAI({
    apiKey,
    vertexai: false,
    apiVersion: 'v1beta',
    httpOptions: {
      baseUrl: endpoint.baseURL,
      headers: { ...endpoint.headers },
    },
  });
  const response = await ai.interactions.create(
    {
      model: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      input: [
        { type: 'text', text: transcriptionInstruction(language) },
        { type: 'audio', mime_type: 'audio/wav', data: wavBase64 },
      ],
      store: false,
      automatic_continuation: false,
    },
    {
      timeout: PROVIDER_TRANSCRIBE_DEADLINE_MS,
      fetchOptions: { signal },
      query: { key: apiKey },
      maxRetries: 0,
    },
  );
  if (response.status !== undefined && response.status !== 'completed') {
    return { ok: false, reason: 'provider-failure' };
  }
  if (typeof response.output_text === 'string') {
    return { ok: true, text: response.output_text.trim() };
  }
  const outputs = (response as { outputs?: unknown }).outputs;
  if (
    response.output_text === undefined
    && (response.status === 'completed' || Array.isArray(response.steps) || Array.isArray(outputs))
  ) {
    return { ok: true, text: '' };
  }
  return { ok: false, reason: 'provider-failure' };
}

async function transcribeWithOpenAI(
  wavBytes: Uint8Array,
  language: InterviewLanguage,
  apiKey: string,
  route: ProviderRoute,
  signal: AbortSignal,
): Promise<TranscriptionOutcome> {
  const endpoint = providerEndpoint('openai', route);
  const client = new OpenAI({
    apiKey,
    organization: null,
    project: null,
    baseURL: endpoint.baseURL,
    defaultHeaders: { ...endpoint.headers },
    fetch: gatewayFetch(endpoint.headers),
    maxRetries: 0,
  });
  // gpt-transcribe takes `languages` (an array), never `language` (transcriptions.d.ts).
  const response = await client.audio.transcriptions.create(
    {
      model: DEFAULT_OPENAI_TRANSCRIBE_MODEL,
      file: await toFile(wavBytes, 'clip.wav', { type: 'audio/wav' }),
      languages: [ISO_639_1[language]],
    },
    { signal, timeout: PROVIDER_TRANSCRIBE_DEADLINE_MS, maxRetries: 0 },
  );
  return typeof response.text === 'string'
    ? { ok: true, text: response.text.trim() }
    : { ok: false, reason: 'provider-failure' };
}

/** Transcribes one validated WAV clip once through AI Gateway; never stores or logs audio or text. */
export async function transcribeProviderAudio(
  bytes: Uint8Array,
  language: InterviewLanguage,
  options: { interviewProvider?: AIProviderType; env?: WorkerEnv; signal?: AbortSignal } = {},
): Promise<TranscriptionOutcome> {
  const keys = providerAudioKeysFromEnv(options.env);
  const route = keys.route;
  if (!route) return { ok: false, reason: 'unavailable' };
  const backend = resolveTranscriptionBackend(options.interviewProvider, keys);
  if (!backend.ok) return { ok: false, reason: 'unavailable' };

  try {
    return await withProviderDeadline(PROVIDER_TRANSCRIBE_DEADLINE_MS, async (deadlineSignal) => {
      const signal = options.signal ? AbortSignal.any([deadlineSignal, options.signal]) : deadlineSignal;
      return backend.provider === 'gemini'
        ? transcribeWithGemini(base64(bytes), language, backend.apiKey, route, signal)
        : transcribeWithOpenAI(bytes, language, backend.apiKey, route, signal);
    });
  } catch (error) {
    if (error instanceof ProviderTimeoutError) return { ok: false, reason: 'timeout' };
    logProviderFailure(backend.provider, 'transcribe', error);
    return { ok: false, reason: 'provider-failure' };
  }
}
