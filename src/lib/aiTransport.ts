/**
 * How provider requests leave the installation: straight to each provider, or
 * through the installation's own Cloudflare AI Gateway.
 */
export type AITransport = 'direct' | 'cloudflare-gateway';

export type AITransportResolution =
  | { ok: true; transport: AITransport }
  | { ok: false; error: 'invalid_ai_transport' };

export function isAITransport(value: unknown): value is AITransport {
  return value === 'direct' || value === 'cloudflare-gateway';
}

type TransportEnv = Readonly<Record<string, string | undefined>>;

/** Exact values only; an absent AI_TRANSPORT is `direct`. */
export function resolveAITransport(env: TransportEnv = process.env): AITransportResolution {
  const configured = env.AI_TRANSPORT?.trim();
  if (!configured || configured === 'direct') return { ok: true, transport: 'direct' };
  if (configured === 'cloudflare-gateway') return { ok: true, transport: 'cloudflare-gateway' };
  return { ok: false, error: 'invalid_ai_transport' };
}
