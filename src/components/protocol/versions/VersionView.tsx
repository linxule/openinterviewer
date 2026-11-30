'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Empty, VersionLine } from '@/components/ui';
import type { StudyRevision } from '@/lib/protocol/types';
import { ProtocolDocument, useDocumentState } from '../ProtocolDocument';
import type { ProtocolPort } from '../store';
import { S } from '../strings';
import { savedBy } from './people';

const noChange = () => {};

/** One earlier version as it was saved, for anyone who can read the study: the same document, with no controls. */
export function VersionView({ port, studyId, number, current, people, personId, versionHref }: {
  port: ProtocolPort;
  studyId: string;
  number: number;
  current: number;
  people: ReadonlyMap<string, string> | null;
  personId: string;
  versionHref: (version: number | null) => string;
}) {
  const [read, setRead] = useState<{ for: number; revision: StudyRevision | 'not-found' | 'failed' } | null>(null);
  useEffect(() => {
    let live = true;
    void port.readRevision({ studyId, revision: number }).then((reply) => {
      if (!live) return;
      setRead({ for: number, revision: reply.status === 'found' ? reply.revision : reply.status === 'not-found' ? 'not-found' : 'failed' });
    });
    return () => { live = false; };
  }, [port, studyId, number]);

  const back = (
    <Link href={versionHref(null)} className="font-sans text-body text-action underline-offset-4 hover:underline">
      {S.versions.back}
    </Link>
  );
  const shown = read?.for === number ? read.revision : null;
  if (shown === 'not-found' || shown === 'failed') {
    return <Empty action={back}>{shown === 'not-found' ? S.versions.notThere(number) : S.versions.readFailed}</Empty>;
  }
  if (!shown) return null;
  return <Stood revision={shown} current={current} people={people} personId={personId} back={back} />;
}

function Stood({ revision, current, people, personId, back }: {
  revision: StudyRevision;
  current: number;
  people: ReadonlyMap<string, string> | null;
  personId: string;
  back: React.ReactNode;
}) {
  const state = useDocumentState(revision.protocol.languages);
  const by = savedBy(revision.createdBy, people);
  return (
    <div className="space-y-8">
      <div className="space-y-2">
        {by !== null ? <VersionLine version={revision.revision} by={by} at={revision.createdAt} /> : null}
        <p className="max-w-measure font-sans text-body text-ink-700">{S.versions.asItStood(current)}</p>
        {back}
      </div>
      <ProtocolDocument draft={revision.protocol} change={noChange} canEdit={false} personId={personId} state={state} />
    </div>
  );
}
