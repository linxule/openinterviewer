// The provider factory: the study's saved provider and model, the Worker's
// keys, and the installation's resolved route become one adapter.

import { AIProvider } from '../ai';
import { GeminiProvider } from './gemini';
import { ClaudeProvider } from './claude';
import { OpenAIProvider } from './openai';
import { OpenRouterProvider } from './openrouter';
import { StudyConfig } from '@/types';
import {
  isProviderType,
  PROVIDER_TYPES,
  ProviderType,
  resolveSynthesisModel,
} from './synthesisModel';
import { providerEndpoint, type ProviderRoute } from './endpoint';
import type { ModelChoice } from '../protocol/types';

export type { ProviderType } from './synthesisModel';
export { PROVIDER_TYPES, isProviderType, resolveSynthesisModel } from './synthesisModel';

/** Provider keys and route for one request, read from the Worker env. */
export interface AIProviderKeys {
  geminiApiKey?: string | null;
  anthropicApiKey?: string | null;
  openaiApiKey?: string | null;
  openrouterApiKey?: string | null;
  /** The resolved provider route (resolveProviderRoute); the factory refuses without it. */
  route?: ProviderRoute;
}

/** The study's saved provider, refused when absent or unknown. */
export function resolveProviderType(studyConfig: StudyConfig): ProviderType {
  const configuredProvider = studyConfig.aiProvider;
  if (!configuredProvider) {
    throw new Error('Canonical study is missing an explicit AI provider');
  }
  if (!isProviderType(configuredProvider)) {
    throw new Error(`Unsupported AI provider: ${configuredProvider}`);
  }
  return configuredProvider;
}

/**
 * The Worker env is the only key source. A missing key is passed as '' so the
 * adapter refuses, and every adapter gets an explicit endpoint from the
 * resolved route.
 */
export function providerFor({ provider, model }: ModelChoice, keys: AIProviderKeys): AIProvider {
  const route = keys.route;
  if (!route) throw new Error('The provider route is not configured for this deployment');
  const endpoint = providerEndpoint(provider, route);
  switch (provider) {
    case 'claude':
      return new ClaudeProvider(model, keys.anthropicApiKey || '', endpoint);
    case 'openai':
      return new OpenAIProvider(model, keys.openaiApiKey || '', endpoint);
    case 'openrouter':
      return new OpenRouterProvider(model, keys.openrouterApiKey || '', endpoint);
    case 'gemini':
      return new GeminiProvider(model, keys.geminiApiKey || '', endpoint);
  }
}

/** A 5.x study's adapter: its saved provider and model. */
export function getInterviewProvider(studyConfig: StudyConfig, keys: AIProviderKeys): AIProvider {
  const provider = resolveProviderType(studyConfig);
  const model = studyConfig.aiModel;
  if (!model) {
    throw new Error('Canonical study is missing an explicit AI model');
  }
  return providerFor({ provider, model }, keys);
}

export { GeminiProvider } from './gemini';
export { ClaudeProvider } from './claude';
export { OpenAIProvider } from './openai';
export { OpenRouterProvider } from './openrouter';
