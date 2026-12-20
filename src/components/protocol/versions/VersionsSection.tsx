'use client';

import { useEffect, useState } from 'react';
import { Empty, Register, RegisterRow, Section, Time } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { RevisionSummary } from '@/lib/storage/methods';
import type { ProtocolPort } from '../store';
import { S } from '../strings';
import { savedBy } from './people';

/**
 * The study's versions, newest first: who saved each and when, and the
 * interviews that ran under it. Each row opens that version as it was saved.
 * Rendered quietly at the foot only once more than one version exists (`current > 1`);
 * the list is asked for when opened, and again after a save.
 */
export function VersionsSection({ port, studyId, current, versionHref }: {
  port: ProtocolPort;
  studyId: string;
  /** The current version's number; 0 before the first save. */
  current: number;
  versionHref: (version: number | null) => string;
}) {
  const [open, setOpen] = useState(false);
  const [listed, setListed] = useState<{ for: number; revisions: RevisionSummary[]; people: Person[] } | 'failed' | null>(null);

  useEffect(() => {
    if (!open || current <= 1) return;
    let live = true;
    void port.listRevisions({ studyId }).then((reply) => {
      if (live) setListed(reply.status === 'revisions' ? { for: current, revisions: reply.revisions, people: reply.people } : 'failed');
    });
    return () => { live = false; };
  }, [open, port, studyId, current]);

  if (current <= 1) return null;
  const shown = listed && listed !== 'failed' && listed.for === current ? listed : null;
  if (shown && shown.revisions.length <= 1) return null;
  const revisions = shown ? [...shown.revisions].sort((a, b) => b.revision - a.revision) : null;
  const people = shown?.people ?? [];

  return (
    <Section
      id="versions"
      title={S.versions.title}
      intro={S.versions.intro}
      fold={{ open, onToggle: () => setOpen(!open), summary: S.versions.summary(current) }}
    >
      {listed === 'failed' ? (
        <Empty>{S.versions.failed}</Empty>
      ) : !revisions ? (
        <p className="font-sans text-body text-ink-500">{S.versions.loading}</p>
      ) : (
        <Register label={S.versions.list}>
          {revisions.map((revision) => {
            const by = savedBy(revision.createdBy, people);
            return (
              <RegisterRow
                key={revision.revision}
                href={versionHref(revision.revision === current ? null : revision.revision)}
                title={S.versions.row(revision.revision)}
                facts={[
                  ...(revision.revision === current ? [S.versions.current] : []),
                  ...(by === null ? [] : [by === 'upgrade' ? S.versions.upgrade : S.versions.by(by)]),
                  <Time key="at" at={revision.createdAt} format="datetime" />,
                  ...(revision.interviews > 0 ? [S.versions.interviews(revision.interviews)] : []),
                  ...(revision.inProgress > 0 ? [S.versions.inProgress(revision.inProgress)] : []),
                ]}
              />
            );
          })}
        </Register>
      )}
    </Section>
  );
}
