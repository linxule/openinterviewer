// The installation's canonical public origin, for absolute URLs such as
// participant links. It must be an explicit HTTPS APP_BASE_URL that is not a
// loopback host; nothing is inferred from a request or a platform variable.

import { normalizeClientAddress } from './runtime/clientAddress';

type BaseUrlEnv = Readonly<Record<string, string | undefined>>;

const IPV6_LOOPBACK = '0000:0000:0000:0000:0000:0000:0000:0001';

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  // WHATWG URL serializes IPv6 hosts in brackets and IPv4 in dotted-quad form.
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const address = normalizeClientAddress(literal);
  if (!address) return false;
  return address === IPV6_LOOPBACK || address.startsWith('127.');
}

export function parseAppBaseUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return url;
  } catch {
    return null;
  }
}

export function formatAppBaseUrl(url: URL): string {
  return url.origin;
}

export function getAppBaseUrl(env: BaseUrlEnv = process.env): string {
  const configured = env.APP_BASE_URL?.trim();
  if (!configured) throw new Error('APP_BASE_URL is required');
  const url = parseAppBaseUrl(configured);
  if (!url) throw new Error('APP_BASE_URL is invalid');
  if (url.protocol !== 'https:' || isLocalHostname(url.hostname)) {
    throw new Error('APP_BASE_URL must be a stable HTTPS origin');
  }
  return formatAppBaseUrl(url);
}

export function isLocalAppHost(hostname: string): boolean {
  return isLocalHostname(hostname);
}
