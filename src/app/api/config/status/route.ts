// GET /api/config/status - Which providers this installation can use, for a
// signed-in researcher. Non-secret booleans and transport identity only,
// never key values. Provider keys come from the Worker invocation env.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getRequestContext } from '@/lib/researcherContext';
import { resolveAITransport } from '@/lib/aiTransport';
import { logRequestFailure } from '@/lib/requestLog';
import { voiceTranscriptionAvailable } from '@/lib/transcription/workersAi';
import { analysisLanguageSetting } from '@/lib/i18n/analysisLanguage';

/** The installation's analysis language; an invalid ANALYSIS_LANGUAGE is reported, and analysis stays in English. */
function analysisLanguageStatus() {
  const setting = analysisLanguageSetting();
  return setting.ok ? { analysisLanguage: setting.language } : { analysisLanguage: 'en', analysisLanguageInvalid: true };
}

function notConfigured(error?: string) {
  return NextResponse.json(
    { error: error || 'This deployment is not configured.', retryable: false },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET() {
  try {
    const transport = resolveAITransport();
    if (!transport.ok) return notConfigured();
    const { authorized, context, error, statusCode } = await getRequestContext();
    if (!authorized) {
      return NextResponse.json({ error: error || 'Authentication required' }, { status: 401 });
    }
    if (!context) {
      return statusCode && statusCode !== 401
        ? NextResponse.json({ error: error || 'Service unavailable' }, { status: statusCode, headers: { 'Cache-Control': 'no-store' } })
        : notConfigured(error);
    }
    // Key availability is booleans only; an installation binds any subset of
    // the four provider keys.
    return NextResponse.json({
      aiTransport: transport.transport,
      hasAnthropicKey: !!context.anthropicApiKey,
      hasGeminiKey: !!context.geminiApiKey,
      hasOpenAiKey: !!context.openaiApiKey,
      hasOpenRouterKey: !!context.openrouterApiKey,
      // Workers AI speech-to-text for voice input (the Worker's AI binding).
      hasVoiceTranscription: voiceTranscriptionAvailable(),
      ...analysisLanguageStatus(),
    });
  } catch (error) {
    logRequestFailure({
      event: 'route.failure',
      route: '/api/config/status',
      method: 'GET',
      status: 500,
    }, error);
    return NextResponse.json(
      { error: 'Failed to check configuration status' },
      { status: 500 }
    );
  }
}
