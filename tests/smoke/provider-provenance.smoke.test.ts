// Live-provider provenance smoke: one paid synthesizeInterview call through
// the real adapter, to confirm the served response carries a non-blank
// `model` (execution() in providers/shared.ts throws otherwise).
//
// Scope, deliberately narrow:
// - Skipped entirely unless SMOKE_PROVIDER names one provider.
// - The adapter is built on the provider's own API (tests/unit/directEndpoint.ts),
//   not a gateway; nothing is read from or written to any store.
// - Synthetic study and transcript only. Output: provider, requested model,
//   served model, routed provider, and a failure class. Never the synthesis
//   body, never a raw response, never a key.
// - Every test refuses to start unless exactly one provider credential is set.
// - Every call is one HTTP attempt: the adapters disable SDK retries.
//   SMOKE_EXPLORATION=1 adds the exploration call. SMOKE_TURN=low|medium adds
//   a greeting (always low) and one conversation turn at that effort
//   (synthesis always runs at medium).
// - On failure the original error is never rethrown: see smokeFailure.ts.
//
// Usage (one provider, one credential):
//   SMOKE_PROVIDER=openai OPENAI_API_KEY=<injected-in-environment> \
//     npx vitest run --config vitest.smoke.config.mts
// Optional: SMOKE_MODEL to override the provider's default model.

import { describe, expect, it } from 'vitest';
import type { AIProvider } from '@/lib/ai';
import { ClaudeProvider, GeminiProvider, OpenAIProvider, OpenRouterProvider, isProviderType } from '@/lib/providers';
import { directEndpoint } from '../unit/directEndpoint';
import { classifySmokeFailure, sanitizedSmokeError } from './smokeFailure';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type AIProviderType,
  type BehaviorData,
  type InterviewMessage,
  type StudyConfig,
  type StoredInterview,
} from '@/types';

const selected = process.env.SMOKE_PROVIDER?.trim() ?? '';
const provider = isProviderType(selected) ? selected : null;

const DEFAULT_MODEL: Record<string, string> = {
  gemini: DEFAULT_GEMINI_MODEL,
  claude: DEFAULT_CLAUDE_MODEL,
  openai: DEFAULT_OPENAI_MODEL,
  openrouter: DEFAULT_OPENROUTER_MODEL,
};

const KEY_ENV: Record<string, string> = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

function syntheticStudy(aiProvider: StudyConfig['aiProvider'], aiModel: string): StudyConfig {
  return {
    id: 'smoke-study',
    name: 'Smoke study',
    description: 'Synthetic study for a provenance smoke test.',
    researchQuestion: 'How do people decide when to replace a worn-out kitchen tool?',
    coreQuestions: [
      'What was the last kitchen tool you replaced?',
      'What made you decide it was time?',
      'Did anything about the replacement surprise you?',
    ],
    topicAreas: ['Replacement triggers', 'Purchase decision'],
    profileSchema: [
      { id: 'role', label: 'Cooking frequency', extractionHint: 'How often they cook', required: false },
    ],
    aiBehavior: 'standard',
    aiProvider,
    aiModel,
    ...(process.env.SMOKE_TURN === 'medium' ? { enableReasoning: true } : {}),
    consentText: 'Synthetic consent.',
    createdAt: 1_700_000_000_000,
  };
}

const TRANSCRIPT: InterviewMessage[] = [
  { id: 'm1', role: 'ai', content: 'What was the last kitchen tool you replaced?', timestamp: 1_700_000_000_000 },
  { id: 'm2', role: 'user', content: 'A non-stick frying pan. The coating had started flaking.', timestamp: 1_700_000_010_000 },
  { id: 'm3', role: 'ai', content: 'What made you decide it was time?', timestamp: 1_700_000_020_000 },
  { id: 'm4', role: 'user', content: 'Eggs kept sticking, and I read that flaking coating is not great to eat. I put it off for a month though.', timestamp: 1_700_000_030_000 },
];

const BEHAVIOR: BehaviorData = {
  timePerTopic: {},
  messagesPerTopic: {},
  topicsExplored: ['Replacement triggers'],
  contradictions: [],
};

/** Refuses to run a paid call unless this provider's credential, and no other, is set. */
function requireOneCredential(name: keyof typeof KEY_ENV): void {
  const keyEnv = KEY_ENV[name];
  if (!process.env[keyEnv]?.trim()) throw new Error(`${keyEnv} is not set; inject only this provider's credential`);
  for (const [other, env] of Object.entries(KEY_ENV)) {
    if (other !== name && process.env[env]?.trim()) {
      throw new Error(`${env} is also set; run with exactly one provider credential`);
    }
  }
}

/** The study's adapter on the provider's own API, with the one injected credential; a gateway configuration in the shell is never read. */
function directAdapter(study: StudyConfig): AIProvider {
  const name = study.aiProvider as AIProviderType;
  const key = process.env[KEY_ENV[name]] ?? '';
  const model = study.aiModel as string;
  const endpoint = directEndpoint(name);
  switch (name) {
    case 'gemini': return new GeminiProvider(model, key, endpoint);
    case 'claude': return new ClaudeProvider(model, key, endpoint);
    case 'openai': return new OpenAIProvider(model, key, endpoint);
    case 'openrouter': return new OpenRouterProvider(model, key, endpoint);
    default: throw new Error(`unknown provider ${name}`);
  }
}

describe.skipIf(!provider)('live provider provenance smoke', () => {
  it(`${provider ?? '(none)'}: synthesizeInterview returns a served model`, async () => {
    if (!provider) return;
    requireOneCredential(provider);

    const model = process.env.SMOKE_MODEL?.trim() || DEFAULT_MODEL[provider];
    const study = syntheticStudy(provider, model);
    const adapter = directAdapter(study);

    try {
      const result = await adapter.synthesizeInterview(TRANSCRIPT, study, BEHAVIOR, null, {
        kind: 'queued-synthesis', deadlineMs: 120_000,
      });
      const { execution } = result;
      console.log(JSON.stringify({
        smoke: 'provider-provenance',
        provider: execution.provider,
        requestedModel: execution.requestedModel,
        servedModel: execution.model,
        ...(execution.routedProvider ? { routedProvider: execution.routedProvider } : {}),
        themes: result.value.themes.length,
      }));
      expect(execution.provider).toBe(provider);
      expect(execution.requestedModel).toBe(model);
      expect(execution.model.trim().length).toBeGreaterThan(0);
    } catch (error) {
      // Report the class and kind only, then throw a fresh error carrying
      // nothing else. A missing served model surfaces as
      // ProviderFailure/invalid-response — the finding this smoke exists to
      // detect; do not retry, bring the class back.
      const failure = classifySmokeFailure(error);
      console.log(JSON.stringify({ smoke: 'provider-provenance', provider, requestedModel: model, failure }));
      throw sanitizedSmokeError(failure);
    }
  });

  it.skipIf(!['low', 'medium'].includes(process.env.SMOKE_TURN ?? ''))(`${provider ?? '(none)'}: a greeting at low and a conversation turn at the study's reasoning effort are accepted`, async () => {
    if (!provider) return;
    requireOneCredential(provider);
    const model = process.env.SMOKE_MODEL?.trim() || DEFAULT_MODEL[provider];
    const study = syntheticStudy(provider, model);
    const adapter = directAdapter(study);
    try {
      const greeting = await adapter.getInterviewGreeting(study);
      const turn = await adapter.generateInterviewResponse(
        TRANSCRIPT.slice(0, 2), study, null,
        { questionsAsked: [0], total: study.coreQuestions.length, currentPhase: 'core-questions', isComplete: false },
        '',
      );
      console.log(JSON.stringify({
        smoke: 'conversation-turn', provider, requestedModel: model, greetingEffort: 'low', turnEffort: process.env.SMOKE_TURN,
        greeted: greeting.trim().length > 0, replied: turn.message.trim().length > 0,
      }));
      expect(greeting.trim().length).toBeGreaterThan(0);
      expect(turn.message.trim().length).toBeGreaterThan(0);
    } catch (error) {
      const failure = classifySmokeFailure(error);
      console.log(JSON.stringify({ smoke: 'conversation-turn', provider, requestedModel: model, failure }));
      throw sanitizedSmokeError(failure);
    }
  });

  it.skipIf(process.env.SMOKE_EXPLORATION !== '1')(`${provider ?? '(none)'}: exploreStudy returns a served model`, async () => {
    if (!provider) return;
    requireOneCredential(provider);
    const model = process.env.SMOKE_MODEL?.trim() || DEFAULT_MODEL[provider];
    const study = syntheticStudy(provider, model);
    const interview: StoredInterview = {
      id: 'smoke-interview', studyId: study.id, studyName: study.name,
      participantProfile: { id: 'synthetic-person', fields: [], rawContext: '', timestamp: study.createdAt },
      transcript: TRANSCRIPT, synthesis: null, behaviorData: BEHAVIOR,
      createdAt: study.createdAt, completedAt: 1_700_000_040_000,
      status: 'completed', studyRevision: 1, collectionConfig: study,
    };
    try {
      const result = await directAdapter(study).exploreStudy({
        question: 'What replacement triggers does this participant describe? Cite the interview and explain the limits of this one-person dataset.',
        studyConfig: study, interviews: [interview],
      }, { kind: 'exploration', deadlineMs: 120_000 });
      const { execution } = result;
      console.log(JSON.stringify({
        smoke: 'study-exploration', provider: execution.provider,
        requestedModel: execution.requestedModel, servedModel: execution.model,
        ...(execution.routedProvider ? { routedProvider: execution.routedProvider } : {}),
        findings: result.value.findings.length,
      }));
      expect(execution.provider).toBe(provider);
      expect(execution.requestedModel).toBe(model);
      expect(execution.model.trim().length).toBeGreaterThan(0);
    } catch (error) {
      const failure = classifySmokeFailure(error);
      console.log(JSON.stringify({ smoke: 'study-exploration', provider, requestedModel: model, failure }));
      throw sanitizedSmokeError(failure);
    }
  });
});
