// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeAITransport, resolveAITransport } from '@/lib/aiTransport';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('AI transport configuration', () => {
  it.each([undefined, '', '  ', 'direct', ' direct '])('AI_TRANSPORT=%j is the direct transport', (value) => {
    expect(resolveAITransport({ AI_TRANSPORT: value })).toEqual({ ok: true, transport: 'direct' });
  });

  it('accepts the installation\'s own Cloudflare AI Gateway', () => {
    expect(resolveAITransport({ AI_TRANSPORT: 'cloudflare-gateway' })).toEqual({ ok: true, transport: 'cloudflare-gateway' });
  });

  it.each(['automatic', 'gateway', 'Direct', 'cloudflare'])('fails closed on the unsupported value %j', (value) => {
    expect(resolveAITransport({ AI_TRANSPORT: value })).toEqual({ ok: false, error: 'invalid_ai_transport' });
  });

  it('reads process.env by default, and the throwing form names the error but never the value', () => {
    vi.stubEnv('AI_TRANSPORT', 'cloudflare-gateway');
    expect(resolveAITransport()).toEqual({ ok: true, transport: 'cloudflare-gateway' });
    expect(activeAITransport()).toBe('cloudflare-gateway');

    vi.stubEnv('AI_TRANSPORT', 'carrier-pigeon');
    expect(() => activeAITransport()).toThrow('Unsupported deployment configuration: invalid_ai_transport');
    try {
      activeAITransport();
    } catch (error) {
      expect(String(error)).not.toContain('carrier-pigeon');
    }
  });
});
