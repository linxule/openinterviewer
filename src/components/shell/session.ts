'use client';

// Leaving and re-entering the researcher's sign-in. With Cloudflare Access,
// sign-out is a direct link to `https://<team>.cloudflareaccess.com/cdn-cgi/access/logout`.

import { createContext, createElement, useContext, type ReactNode } from 'react';
import { accessLogoutUrl } from '@/lib/accessUrls';

const AccessLogoutContext = createContext<string | null | undefined>(undefined);

export function AccessSessionProvider({
  teamDomain,
  logoutUrl,
  children,
}: {
  teamDomain?: string | null;
  logoutUrl?: string | null;
  children: ReactNode;
}) {
  const resolved = logoutUrl !== undefined ? logoutUrl : accessLogoutUrl(teamDomain);
  return createElement(AccessLogoutContext.Provider, { value: resolved }, children);
}

/**
 * The Cloudflare Access logout URL (`https://<team>.cloudflareaccess.com/cdn-cgi/access/logout`)
 * when Access is configured, or `null` on legacy 5.x cookie fixtures.
 */
export function useAccessLogoutUrl(): string | null {
  const provided = useContext(AccessLogoutContext);
  if (provided !== undefined) return provided;
  return accessLogoutUrl(process.env.NEXT_PUBLIC_CF_ACCESS_TEAM_DOMAIN);
}

/** Where a signed-out person signs in, coming back to the page they were on. */
export function signInHref(returnTo: string): string {
  return `/login?redirect=${encodeURIComponent(returnTo)}`;
}

/** Ends the 5.x cookie sign-in when Access logout URL is not configured. */
export async function endSignIn(): Promise<boolean> {
  try {
    return (await fetch('/api/auth', { method: 'DELETE' })).ok;
  } catch {
    return false;
  }
}
