// POST /p/api/transcribe - one voice clip to text, in the session's language.
// The body is a 16 kHz mono 16-bit WAV of at most 60 seconds. The store admits
// the request (the session's version takes voice through the installation or a
// provider, and the limits allow it) before one transcription runs: Workers AI
// for 'installation' (never through AI Gateway), or the study's provider over AI
// Gateway for 'provider'. Neither the audio nor the text is stored or logged.

export const dynamic = 'force-dynamic';

import { noStoreJson } from '@/lib/noStoreJson';
import { readBoundedBytes, requestMediaType } from '@/lib/requestBody';
import { logRequestEvent } from '@/lib/requestLog';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { isAcceptedVoiceClip, MAX_VOICE_BYTES, transcribeVoiceClip, voiceTranscriptionAvailable } from '@/lib/transcription/workersAi';
import { providerAudioAvailable, transcribeProviderAudio } from '@/lib/transcription/providerAudio';
import { budgetFor, isShared, noSession, participantRoute, participantSession, replied, sharedResponse } from '../participant';

const ROUTE = '/p/api/transcribe';

/** The microphone control reads the HTTP status: 429 and 503 have their own words, the rest is "could not be turned into text". */
const refusal = (http: number, status: 'not-a-clip' | 'voice-unavailable' | 'voice-failed') => noStoreJson({ status }, http);

export function POST(request: Request) {
  return participantRoute(ROUTE, request, async (methods) => {
    // Nothing of the audio is read for a request that is no participant's.
    const session = await participantSession(request);
    if (!session) return noSession();
    if (requestMediaType(request) !== 'audio/wav') return refusal(415, 'not-a-clip');
    const body = await readBoundedBytes(request, MAX_VOICE_BYTES);
    if (!body.ok) return refusal(body.status, 'not-a-clip');
    if (!isAcceptedVoiceClip(body.bytes)) return refusal(400, 'not-a-clip');

    // Admission returns the mode; check before admission only that some voice backend exists.
    const env: WorkerEnv = currentWorkerInvocation()?.env ?? (process.env as WorkerEnv);
    if (!voiceTranscriptionAvailable() && !providerAudioAvailable(env)) return refusal(503, 'voice-unavailable');
    const reply = await methods.admitTranscription({
      sessionDigest: session.digest,
      budget: budgetFor(session, 'transcribe'),
      now: Date.now(),
    });
    if (isShared(reply)) return sharedResponse(ROUTE, reply);
    if (reply.status !== 'admitted') return replied(reply, { 'not-offered': 403, 'not-found': 404, ended: 410, limited: 429 });

    const providerMode = reply.mode === 'provider';
    const available = providerMode
      ? reply.interviewProvider !== undefined && providerAudioAvailable(env, reply.interviewProvider)
      : voiceTranscriptionAvailable();
    if (!available) return refusal(503, 'voice-unavailable');

    const outcome = providerMode
      ? await transcribeProviderAudio(body.bytes, reply.language, { env, interviewProvider: reply.interviewProvider })
      : await transcribeVoiceClip(body.bytes, reply.language);
    if (outcome.ok) return noStoreJson({ text: outcome.text });
    logRequestEvent({ event: 'route.failure', route: ROUTE, method: 'POST', reason: outcome.reason });
    return outcome.reason === 'unavailable' ? refusal(503, 'voice-unavailable') : refusal(502, 'voice-failed');
  });
}
