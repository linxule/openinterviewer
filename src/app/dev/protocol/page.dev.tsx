'use client';

// Development only: the Protocol place on synthetic studies, for people to look
// at and for the screenshot script. `?fixture=new|upgraded|reader`; add
// `&someone-first` to have another person save before the first save.

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import { FIXTURES, fixtureProps, type Fixture } from './fixtures';

function DevProtocol() {
  const params = useSearchParams();
  const requested = params.get('fixture');
  const fixture: Fixture = FIXTURES.includes(requested as Fixture) ? requested as Fixture : 'upgraded';
  const someoneFirst = params.has('someone-first');
  const props = useMemo(() => fixtureProps(fixture, someoneFirst), [fixture, someoneFirst]);
  return (
    <main className="min-h-dvh bg-paper-0">
      <ProtocolPlace key={`${fixture}-${someoneFirst}`} {...props} />
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DevProtocol />
    </Suspense>
  );
}
