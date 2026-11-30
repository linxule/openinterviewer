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

/**
 * Resolve the provider exactly as the provider factory does.
 *
 * Keep this normalization centralized so provenance cannot claim an invalid
 * environment value while the factory silently falls back to Gemini.
 */
export function resolveProviderType(studyConfig?: StudyConfig): ProviderType {
  if (studyConfig && !studyConfig.aiProvider) {
    throw new Error('Canonical study is missing an explicit AI provider');
  }
  const configuredProvider = studyConfig?.aiProvider || process.env.AI_PROVIDER;
  if (configuredProvider === undefined || configuredProvider === '') return 'gemini';
  if (!isProviderType(configuredProvider)) {
    throw new Error(`Unsupported AI provider: ${configuredProvider}`);
  }
  return configuredProvider;
}

/**
 * The Worker env is the only key source. A missing key is passed as '' so the
 * adapter refuses instead of reading process.env, and every adapter gets an
 * explicit endpoint from the resolved route.
 */
export function getInterviewProvider(studyConfig?: StudyConfig, keys?: AIProviderKeys): AIProvider {
  const providerType = resolveProviderType(studyConfig);
  if (studyConfig && !studyConfig.aiModel) {
    throw new Error('Canonical study is missing an explicit AI model');
  }
  const model = studyConfig?.aiModel;
  const route = keys?.route;
  if (!route) throw new Error('The provider route is not configured for this deployment');
  const endpoint = providerEndpoint(providerType, route);
  switch (providerType) {
    case 'claude':
      return new ClaudeProvider(model, keys?.anthropicApiKey || '', endpoint);
    case 'openai':
      return new OpenAIProvider(model, keys?.openaiApiKey || '', endpoint);
    case 'openrouter':
      return new OpenRouterProvider(model, keys?.openrouterApiKey || '', endpoint);
    case 'gemini':
      return new GeminiProvider(model, keys?.geminiApiKey || '', endpoint);
  }
}

export { GeminiProvider } from './gemini';
export { ClaudeProvider } from './claude';
export { OpenAIProvider } from './openai';
export { OpenRouterProvider } from './openrouter';
