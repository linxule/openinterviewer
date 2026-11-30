/**
 * How provider requests leave the installation: straight to each provider, or
 * through the installation's own Cloudflare AI Gateway.
 */
export type AITransport = 'direct' | 'cloudflare-gateway';

export type AITransportResolution =
  | { ok: true; transport: AITransport }
  | { ok: false; error: 'invalid_ai_transport' };

type TransportEnv = Readonly<Record<string, string | undefined>>;

/** Exact values only; an absent AI_TRANSPORT is `direct`. */
export function resolveAITransport(env: TransportEnv = process.env): AITransportResolution {
  const configured = env.AI_TRANSPORT?.trim();
  if (!configured || configured === 'direct') return { ok: true, transport: 'direct' };
  if (configured === 'cloudflare-gateway') return { ok: true, transport: 'cloudflare-gateway' };
  return { ok: false, error: 'invalid_ai_transport' };
}

/** Throws a fixed, value-free message when AI_TRANSPORT is not a supported value. */
export function activeAITransport(env: TransportEnv = process.env): AITransport {
  const resolved = resolveAITransport(env);
  if (!resolved.ok) throw new Error(`Unsupported deployment configuration: ${resolved.error}`);
  return resolved.transport;
}
