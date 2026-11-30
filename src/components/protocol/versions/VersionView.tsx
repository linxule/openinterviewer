'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Empty, VersionLine } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { StudyRevision } from '@/lib/protocol/types';
import { ProtocolDocument, useDocumentState } from '../ProtocolDocument';
import type { ProtocolPort } from '../store';
import { S } from '../strings';
import { savedBy } from './people';

const noChange = () => {};

/** One earlier version as it was saved, for anyone who can read the study: the same document, with no controls. */
export function VersionView({ port, studyId, number, current, personId, versionHref }: {
  port: ProtocolPort;
  studyId: string;
  number: number;
  current: number;
  personId: string;
  versionHref: (version: number | null) => string;
}) {
  const [read, setRead] = useState<{ for: number; revision: StudyRevision | 'not-found' | 'failed'; people: Person[] } | null>(null);
  useEffect(() => {
    let live = true;
    void port.readRevision({ studyId, revision: number }).then((reply) => {
      if (!live) return;
      setRead(reply.status === 'found'
        ? { for: number, revision: reply.revision, people: reply.people }
        : { for: number, revision: reply.status === 'not-found' ? 'not-found' : 'failed', people: [] });
    });
    return () => { live = false; };
  }, [port, studyId, number]);

  const back = (
    <Link href={versionHref(null)} className="font-sans text-body text-action underline-offset-4 hover:underline">
      {S.versions.back}
    </Link>
  );
  const shown = read?.for === number ? read : null;
  if (!shown) return null;
  if (shown.revision === 'not-found' || shown.revision === 'failed') {
    return <Empty action={back}>{shown.revision === 'not-found' ? S.versions.notThere(number) : S.versions.readFailed}</Empty>;
  }
  return <Stood revision={shown.revision} current={current} people={shown.people} personId={personId} back={back} />;
}

function Stood({ revision, current, people, personId, back }: {
  revision: StudyRevision;
  current: number;
  people: Person[];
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
      <ProtocolDocument studyId={revision.studyId} draft={revision.protocol} change={noChange} canEdit={false} personId={personId} state={state} />
    </div>
  );
}
