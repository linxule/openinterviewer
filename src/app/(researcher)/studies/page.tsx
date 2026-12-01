'use client';

// The Studies list (/studies).

import { TopPlace } from '@/components/shell/TopPlace';
import { useMe } from '@/components/shell/me';
import { usePorts } from '@/components/shell/ports';
import { Studies } from '@/components/studies/Studies';
import { S } from '@/components/studies/strings';

export default function StudiesPage() {
  const { studies } = usePorts();
  const { signedOut } = useMe();
  return (
    <TopPlace heading={S.heading} notLoaded={S.notLoaded}>
      {(person) => <Studies port={studies} person={person} onSignedOut={signedOut} />}
    </TopPlace>
  );
}
