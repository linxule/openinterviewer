'use client';

// Leaving and re-entering the researcher's Cloudflare Access sign-in.
// Sign-out goes to `https://<team>.cloudflareaccess.com/cdn-cgi/access/logout`;
// signing in again reloads the target document so Access intercepts the request.

import { createContext, createElement, useContext, type ReactNode } from 'react';
import { accessLogoutUrl } from '@/lib/accessUrls';

type AccessSessionValue = {
  logoutUrl: string | null;
  signIn: (returnTo: string) => void;
};

function defaultSignIn(returnTo: string): void {
  window.location.assign(returnTo);
}

const AccessSessionContext = createContext<AccessSessionValue>({
  logoutUrl: null,
  signIn: defaultSignIn,
});

export function AccessSessionProvider({
  teamDomain,
  logoutUrl,
  onSignIn = defaultSignIn,
  children,
}: {
  teamDomain?: string | null;
  logoutUrl?: string | null;
  onSignIn?: (returnTo: string) => void;
  children: ReactNode;
}) {
  const resolved = logoutUrl !== undefined ? logoutUrl : accessLogoutUrl(teamDomain);
  return createElement(AccessSessionContext.Provider, { value: { logoutUrl: resolved, signIn: onSignIn } }, children);
}

/**
 * The Cloudflare Access logout URL (`https://<team>.cloudflareaccess.com/cdn-cgi/access/logout`),
 * or null when rendered outside `AccessSessionProvider` in isolated tests.
 */
export function useAccessLogoutUrl(): string | null {
  return useContext(AccessSessionContext).logoutUrl;
}

/** Navigates the document to `returnTo` so Cloudflare Access authenticates the request. */
export function useSignIn(): (returnTo: string) => void {
  return useContext(AccessSessionContext).signIn;
}
