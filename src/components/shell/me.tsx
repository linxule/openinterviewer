'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MeReply } from './port';
import { usePorts } from './ports';

export type MeState = MeReply | { status: 'loading' };

const MeContext = createContext<{
  me: MeState;
  /** Asks again, after a reply that could not say who is signed in. */
  reload: () => void;
  /** A request under this shell found the sign-in ended. */
  signedOut: () => void;
}>({ me: { status: 'loading' }, reload: () => {}, signedOut: () => {} });

/** Who is signed in, asked once for every researcher page under the shell. */
export function MeProvider({ children }: { children: ReactNode }) {
  const { shell } = usePorts();
  const [me, setMe] = useState<MeState>({ status: 'loading' });
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    let current = true;
    void shell.whoAmI().then((reply) => {
      if (current) setMe(reply);
    });
    return () => {
      current = false;
    };
  }, [shell, asked]);

  const reload = useCallback(() => {
    setMe({ status: 'loading' });
    setAsked((count) => count + 1);
  }, []);
  const signedOut = useCallback(() => setMe({ status: 'signed-out' }), []);
  const value = useMemo(() => ({ me, reload, signedOut }), [me, reload, signedOut]);
  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}

export function useMe() {
  return useContext(MeContext);
}
