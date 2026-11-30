'use client';

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

const AnnounceContext = createContext<(message: string) => void>(() => {});

/**
 * A place's one polite live region: moves, removals and saves are spoken
 * without moving focus. Wrap the place once; `useAnnounce()` speaks.
 */
export function Announcer({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState('');
  // The same words twice in a row are still spoken: a zero-width space changes the text.
  const announce = useCallback((next: string) => {
    setMessage((current) => (current === next ? `${next}​` : next));
  }, []);
  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div role="status" aria-live="polite" className="sr-only">{message}</div>
    </AnnounceContext.Provider>
  );
}

export function useAnnounce() {
  return useContext(AnnounceContext);
}
