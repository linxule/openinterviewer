'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MeReply } from './port';
import { PortsProvider, createResearcherPorts, useProvidedPorts } from './ports';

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
  const provided = useProvidedPorts();
  const [me, setMe] = useState<MeState>({ status: 'loading' });
  const [asked, setAsked] = useState(0);

  const signedOut = useCallback(() => setMe({ status: 'signed-out' }), []);
  const ports = useMemo(
    () => provided ?? createResearcherPorts({ onSignedOut: signedOut }),
    [provided, signedOut],
  );
  const { shell } = ports;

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
  const value = useMemo(() => ({ me, reload, signedOut }), [me, reload, signedOut]);
  return (
    <MeContext.Provider value={value}>
      {provided ? children : <PortsProvider value={ports}>{children}</PortsProvider>}
    </MeContext.Provider>
  );
}

export function useMe() {
  return useContext(MeContext);
}
