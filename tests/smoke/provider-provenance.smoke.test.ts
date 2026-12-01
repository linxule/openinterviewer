// Live-provider provenance smoke: paid structured reading, interviewerTurn,
// and exploreStudy calls through the real adapter, to confirm the served
// response carries a non-blank `model` and accepts each provider dialect.
//
// Scope, deliberately narrow:
// - Skipped entirely unless SMOKE_PROVIDER names one provider.
// - The adapter is built on the provider's own API (tests/unit/directEndpoint.ts),
//   not a gateway; nothing is read from or written to any store.
// - Synthetic study and transcript only. Output: provider, requested model,
//   served model, routed provider, and a failure class. Never the output body,
//   never a raw response, never a key.
// - Every test refuses to start unless exactly one provider credential is set.
// - Every call is one HTTP attempt: the adapters disable SDK retries.

import { describe, expect, it } from 'vitest';
import { interviewerTurn, type AIProvider } from '@/lib/ai';
import { ClaudeProvider, GeminiProvider, OpenAIProvider, OpenRouterProvider, isProviderType } from '@/lib/providers';
import { buildReadingPrompt } from '@/lib/prompts/reading';
import { readingFromReply } from '@/lib/reading/passages';
import { readingResponseSchema } from '@/lib/reading/schemas';
import { directEndpoint } from '../unit/directEndpoint';
import { makeProtocol } from '../fixtures/protocol';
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
function directAdapter(name: AIProviderType, model: string): AIProvider {
  const key = process.env[KEY_ENV[name]] ?? '';
  const endpoint = directEndpoint(name);
  switch (name) {
    case 'gemini': return new GeminiProvider(model, key, endpoint);
    case 'claude': return new ClaudeProvider(model, key, endpoint);
    case 'openai': return new OpenAIProvider(model, key, endpoint);
    case 'openrouter': return new OpenRouterProvider(model, key, endpoint);
  }
}

describe.skipIf(!provider)('live provider provenance smoke', () => {
  it(`${provider ?? '(none)'}: structured interview reading returns a served model`, async () => {
    if (!provider) return;
    requireOneCredential(provider);

    const model = process.env.SMOKE_MODEL?.trim() || DEFAULT_MODEL[provider];
    const protocol = makeProtocol({ models: { interview: { provider, model }, reading: { provider, model }, crossCase: { provider, model }, explore: { provider, model } } });
    const turns = TRANSCRIPT.map((turn, i) => ({
      seq: i + 1,
      role: turn.role === 'ai' ? 'interviewer' as const : 'participant' as const,
      text: turn.content,
    }));
    const prompt = buildReadingPrompt(protocol, turns);
    const adapter = directAdapter(provider, model);

    try {
      const result = await adapter.structured({
        ...prompt,
        schema: readingResponseSchema(protocol.reading.codebook),
        schemaName: 'interview_reading',
        effort: 'medium',
        maxOutputTokens: 8_192,
        deadlineMs: 120_000,
        operation: 'reading',
      }, (v) => readingFromReply(v, turns, protocol.reading.codebook));
      const { execution } = result;
      console.log(JSON.stringify({
        smoke: 'provider-provenance',
        provider,
        requestedModel: model,
        servedModel: execution.model,
        ...(execution.routedProvider ? { routedProvider: execution.routedProvider } : {}),
        passages: result.value.passages.length,
      }));
      expect((execution.model ?? '').trim().length).toBeGreaterThan(0);
    } catch (error) {
      const failure = classifySmokeFailure(error);
      console.log(JSON.stringify({ smoke: 'provider-provenance', provider, requestedModel: model, failure }));
      throw sanitizedSmokeError(failure);
    }
  });

  it.skipIf(!['low', 'medium'].includes(process.env.SMOKE_TURN ?? ''))(`${provider ?? '(none)'}: an opening and a conversation turn at the study's reasoning effort are accepted`, async () => {
    if (!provider) return;
    requireOneCredential(provider);
    const model = process.env.SMOKE_MODEL?.trim() || DEFAULT_MODEL[provider];
    const effort = process.env.SMOKE_TURN === 'medium' ? 'medium' : 'low';
    const protocol = makeProtocol({
      conversationReasoning: effort,
      models: { interview: { provider, model }, reading: { provider, model }, crossCase: { provider, model }, explore: { provider, model } },
    });
    const adapter = directAdapter(provider, model);
    try {
      const opening = await interviewerTurn(adapter, { protocol, language: 'en', turns: [], minutesSinceConsent: 0 });
      const turn = await interviewerTurn(adapter, {
        protocol,
        language: 'en',
        turns: [
          { seq: 1, role: 'interviewer', text: opening.value.text, covered: opening.value.covered, revisit: [], profile: [] },
          { seq: 2, role: 'participant', text: 'A non-stick frying pan whose coating started flaking.' },
        ],
        minutesSinceConsent: 1,
      });
      console.log(JSON.stringify({
        smoke: 'conversation-turn', provider, requestedModel: model, turnEffort: effort,
        greeted: opening.value.text.trim().length > 0, replied: turn.value.text.trim().length > 0,
      }));
      expect(opening.value.text.trim().length).toBeGreaterThan(0);
      expect(turn.value.text.trim().length).toBeGreaterThan(0);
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
      const result = await directAdapter(provider, model).exploreStudy({
        question: 'What replacement triggers does this participant describe? Cite the interview and explain the limits of this one-person dataset.',
        studyConfig: study, interviews: [interview],
      }, 120_000);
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
