'use client';

// Development only: the Protocol place on synthetic studies, inside the study
// frame, for people to look at and for the screenshot script.
//   ?fixture=new|day1|day10|day60   ?as=owner|editor|reader   ?version=<n>
//   &run=<name>: versions shared by every tab of this browser (two tabs, one study)
//   &someone-first: another person saves before this person's first save

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { NightToggle, Page, ResearcherScope, StudyFrame } from '@/components/ui';
import { ProtocolPlace, protocolHeading } from '@/components/protocol/ProtocolPlace';
import { devStudy, FIXTURES, scriptedTurn, VIEWERS, type Fixture, type Viewer } from './fixtures';

function pick<T extends string>(value: string | null, from: readonly T[], fallback: T): T {
  return from.includes(value as T) ? (value as T) : fallback;
}

function DevProtocol() {
  const params = useSearchParams();
  const viewer = pick<Viewer>(params.get('as'), VIEWERS, 'owner');
  // Nobody can read a study that has never been saved: a reader sees it on day 1.
  const requested = pick<Fixture>(params.get('fixture'), FIXTURES, 'day10');
  const fixture = requested === 'new' && viewer === 'reader' ? 'day1' : requested;
  const run = params.get('run');
  const someoneFirst = params.has('someone-first');
  const version = Number(params.get('version')) || null;
  const study = useMemo(() => devStudy(fixture, viewer, { run, someoneFirst }), [fixture, viewer, run, someoneFirst]);

  const versionHref = (n: number | null) => {
    const next = new URLSearchParams(params);
    if (n === null) next.delete('version');
    else next.set('version', String(n));
    return `?${next.toString()}`;
  };
  const current = study.start.kind === 'saved' ? study.start.revision.revision : 0;
  const name = study.start.kind === 'saved' ? study.start.revision.protocol.name : study.start.protocol.name;

  return (
    <ResearcherScope>
      <div className="border-b border-ink-300">
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <span className="text-body font-semibold text-ink-900">OpenInterviewer</span>
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>{study.person.name}</span>
            <NightToggle />
          </span>
        </Page>
      </div>
      <Page className="pt-6">
        <StudyFrame
          studyId={study.studyId}
          studyName={name}
          project={study.project}
          place="protocol"
          heading={protocolHeading(version, current)}
          role={study.role}
          state={current > 0 ? 'Taking participants' : undefined}
        >
          <ProtocolPlace
            key={`${fixture}-${viewer}-${run}-${someoneFirst}`}
            studyId={study.studyId}
            projectId={study.project.id}
            person={study.person}
            role={study.role}
            start={study.start}
            port={study.port}
            versionHref={versionHref}
            viewing={version}
            requestTurn={scriptedTurn}
          />
        </StudyFrame>
      </Page>
    </ResearcherScope>
  );
}

export default function Page_() {
  return (
    <Suspense>
      <DevProtocol />
    </Suspense>
  );
}
