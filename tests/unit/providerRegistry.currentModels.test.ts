import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_BY_PROVIDER, PROVIDER_MODELS } from '@/lib/providerRegistry';

describe('the models the study form offers', () => {
  it('starts newly selected providers on current, explicitly named active models', () => {
    expect(DEFAULT_MODEL_BY_PROVIDER.gemini).toBe('gemini-4-neon');
    expect(DEFAULT_MODEL_BY_PROVIDER.claude).toBe('claude-sonnet-5-5');
    expect(DEFAULT_MODEL_BY_PROVIDER.openai).toBe('gpt-6.2-sol');
    expect(DEFAULT_MODEL_BY_PROVIDER.openrouter).toBe('openai/gpt-6.2-sol');
    expect(PROVIDER_MODELS.openrouter.map((option) => option.id)).toContain('google/gemini-4-neon');
  });

  it('does not offer the expensive flagship or automatic routing', () => {
    const offered = Object.values(PROVIDER_MODELS).flat().map(option => option.id);
    for (const model of ['gpt-6-astra', 'gpt-6.2-astra', 'gpt-6', 'openai/gpt-6.2-astra', 'openrouter/auto']) {
      expect(offered).not.toContain(model);
    }
  });
});
