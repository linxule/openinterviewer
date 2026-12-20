'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ProtocolPlace, protocolHeading } from '@/components/protocol/ProtocolPlace';
import { StudyPlace, type StudyInPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';

function InterviewProtocol() {
  // `?version=3` is an earlier version, opened as it was saved.
  const asked = useSearchParams().get('version') ?? '';
  const viewing = /^[1-9]\d{0,8}$/.test(asked) ? Number(asked) : null;
  return (
    <StudyPlace place="interview-protocol" heading={(current) => protocolHeading(viewing, current.revision)}>
      {(study) => <InFrame {...study} viewing={viewing} />}
    </StudyPlace>
  );
}

function InFrame({ frame, person, found, refresh, viewing }: StudyInPlace & { viewing: number | null }) {
  const { protocol, requestTurn } = usePorts();
  const address = `/studies/${found.study.id}/interview-protocol`;
  return (
    <ProtocolPlace
      key={found.study.id}
      frame={frame}
      projectId={found.study.projectId}
      person={person}
      start={found}
      refresh={refresh}
      port={protocol}
      versionHref={(version) => (version === null ? address : `${address}?version=${version}`)}
      viewing={viewing}
      requestTurn={requestTurn}
    />
  );
}

export default function InterviewProtocolPage() {
  return (
    <Suspense>
      <InterviewProtocol />
    </Suspense>
  );
}
