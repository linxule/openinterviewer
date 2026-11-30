// Leaving and re-entering the researcher's sign-in. The whole of the shell's
// knowledge of how a person signs in is in this file.

/** Where a signed-out person signs in, coming back to the page they were on. */
export function signInHref(returnTo: string): string {
  return `/login?redirect=${encodeURIComponent(returnTo)}`;
}

/** Ends the sign-in. False when the request did not go through, so the person is still signed in. */
export async function endSignIn(): Promise<boolean> {
  try {
    return (await fetch('/api/auth', { method: 'DELETE' })).ok;
  } catch {
    return false;
  }
}
