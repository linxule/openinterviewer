// @vitest-environment node

// Provenance records a synthesis made through Cloudflare AI Gateway as
// `aiTransport: 'cloudflare-gateway'`, accepted only as that exact literal.
// Records without it keep validating unchanged.

import { describe, expect, it } from 'vitest';
import { validateProvenance } from '@/lib/synthesisProvenance';

const direct = { aiProvider: 'claude' as const, aiModel: 'claude-sonnet-5-20260901', requestedAiModel: 'claude-sonnet-5' };

describe('synthesis provenance aiTransport', () => {
  it('keeps the gateway literal', () => {
    expect(validateProvenance({ ...direct, aiTransport: 'cloudflare-gateway' }))
      .toEqual({ ...direct, aiTransport: 'cloudflare-gateway' });
    expect(validateProvenance({
      aiProvider: 'openrouter',
      aiModel: 'openai/gpt-5.6-terra-2026-09-01',
      requestedAiModel: 'openai/gpt-5.6-terra',
      routedProvider: 'OpenAI',
      aiTransport: 'cloudflare-gateway',
    })).toMatchObject({ routedProvider: 'OpenAI', aiTransport: 'cloudflare-gateway' });
  });

  it('validates older records without the member exactly as before', () => {
    expect(validateProvenance(direct)).toEqual(direct);
    expect(validateProvenance(direct)).not.toHaveProperty('aiTransport');
  });

  it.each(['direct', 'gateway', 'Cloudflare-Gateway', '', null, 1, {}])('refuses any other value (%j)', (value) => {
    expect(validateProvenance({ ...direct, aiTransport: value })).toBeNull();
  });

  it.each([undefined, 'cloudflare-gateway'])('refuses a routed provider on a native provider (transport %j)', (aiTransport) => {
    expect(validateProvenance({ ...direct, routedProvider: 'anthropic', aiTransport })).toBeNull();
  });

  it('records any well-formed requested model, listed in this release or not', () => {
    const unlisted = { aiProvider: 'gemini' as const, aiModel: 'gemini-2.5-flash-001', requestedAiModel: 'gemini-2.5-flash' };
    expect(validateProvenance(unlisted)).toEqual(unlisted);
    expect(validateProvenance({ ...unlisted, requestedAiModel: ' ' })).toBeNull();
    expect(validateProvenance({ ...unlisted, aiProvider: 'mistral' })).toBeNull();
  });
});
