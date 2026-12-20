'use client';

// Development only: the Protocol place on synthetic studies, inside the study
// frame, for people to look at and for the screenshot script.
//   ?fixture=new|day1|day10|day60   ?as=owner|editor|reader   ?version=<n>
//   &run=<name>: versions shared by every tab of this browser (two tabs, one study)
//   &someone-first: another person saves before this person's first save

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ThemeChoice, Page, ResearcherScope, Wordmark, studyGround } from '@/components/ui';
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
  const initialProtocol = study.start.status === 'found' ? study.start.current.protocol : study.start.protocol;
  const initialRevision = study.start.status === 'found' ? study.start.current.revision : 0;
  const [savedHead, setSavedHead] = useState({
    revision: initialRevision,
    name: initialProtocol.name,
    ground: studyGround(study.studyId, initialProtocol.ground),
  });

  useEffect(() => {
    setSavedHead({
      revision: initialRevision,
      name: initialProtocol.name,
      ground: studyGround(study.studyId, initialProtocol.ground),
    });
  }, [study.studyId, initialRevision, initialProtocol.name, initialProtocol.ground]);

  const refresh = useCallback(() => {
    void study.port.readStudy({ studyId: study.studyId }).then((reply) => {
      if (reply.status !== 'found') return;
      setSavedHead({
        revision: reply.current.revision,
        name: reply.current.protocol.name,
        ground: studyGround(study.studyId, reply.current.protocol.ground),
      });
    });
  }, [study]);

  return (
    <ResearcherScope>
      <div>
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <Wordmark />
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>{study.person.name}</span>
            <ThemeChoice />
          </span>
        </Page>
      </div>
      <Page className="pt-6">
        <ProtocolPlace
          key={`${fixture}-${viewer}-${run}-${someoneFirst}`}
          frame={{
            studyId: study.studyId,
            studyName: savedHead.name,
            ground: savedHead.ground,
            project: study.project,
            place: 'interview-protocol',
            heading: protocolHeading(version, savedHead.revision),
            role: study.role,
            state: savedHead.revision > 0 ? 'Taking participants' : undefined,
            unsaved: savedHead.revision === 0,
          }}
          projectId={study.project.id}
          person={study.person}
          start={study.start}
          refresh={refresh}
          port={study.port}
          versionHref={versionHref}
          viewing={version}
          requestTurn={scriptedTurn}
          uploadStimulus={study.uploadStimulus}
          readStimulus={study.readStimulus}
        />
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
