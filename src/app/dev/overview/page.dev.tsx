'use client';

// Development only: the Overview place on synthetic studies, for people to
// look at and for scripts/dev/overview-screenshots.mjs.
// `?fixture=day1|day10|day60|paused&as=owner|editor|reader`. Changes are kept
// in this page's memory and gone on reload.

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { OverviewPlace, type OverviewPlaceProps } from '@/components/study/OverviewPlace';
import { Button, Empty, Memo, NightToggle, Page, ResearcherScope } from '@/components/ui';
import { FIXTURES, FRAME, PERSON, PROJECT_ROLE, ROLES, fixtureStudy, type Fixture, type FixtureRole, type StudyMemo } from './fixtures';
import { memoryStudy, useShell, type MemoryStudy } from './memoryStudy';

/** The moment the fixtures' days are counted back from. */
const OPENED_AT = Date.now();
const pick = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.includes(value as T) ? value as T : fallback;

/**
 * Stands in for the memos component, which the Interviews place is building:
 * the study's memos under their own heading, with the box only for someone
 * who can edit.
 */
function StudyMemos({ memos, canEdit }: { memos: StudyMemo[]; canEdit: boolean }) {
  return (
    <section aria-labelledby="study-memos">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="study-memos" className="font-sans text-heading text-ink-900">Memos on this study</h2>
        {canEdit && memos.length > 0 ? <Button variant="text">Add a memo</Button> : null}
      </div>
      {memos.length === 0 ? (
        <Empty action={canEdit ? <Button variant="text">Add a memo</Button> : undefined}>No memo on this study yet.</Empty>
      ) : (
        <div className="mt-4 space-y-6">
          {memos.map((memo) => <Memo key={memo.at} author={memo.author} at={memo.at}>{memo.text}</Memo>)}
        </div>
      )}
    </section>
  );
}

/** The place as the shell renders it: the study read once, handed down, read again on refresh. */
function Opened({ study, ...place }: { study: MemoryStudy } & Omit<OverviewPlaceProps, 'study' | 'refresh'>) {
  const { found, refresh } = useShell(study);
  return <OverviewPlace {...place} study={found} refresh={refresh} />;
}

function DevOverview() {
  const params = useSearchParams();
  const fixture: Fixture = pick(FIXTURES, params.get('fixture'), 'day10');
  const as: FixtureRole = pick(ROLES, params.get('as'), 'owner');
  const { study, port, memos } = useMemo(() => {
    const fixed = fixtureStudy(fixture, OPENED_AT);
    const study = memoryStudy(fixed.start);
    return { study, port: study.port(PROJECT_ROLE[as]), memos: fixed.memos };
  }, [fixture, as]);

  return (
    <ResearcherScope>
      <div className="border-b border-ink-300">
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <span className="text-body font-semibold text-ink-900">OpenInterviewer</span>
          <span className="flex items-center gap-4">
            <span className="text-meta text-ink-500">{PERSON[as].name}</span>
            <NightToggle />
          </span>
        </Page>
      </div>
      <Page className="py-8">
        <Opened
          key={`${fixture}-${as}`}
          study={study}
          frame={{ ...FRAME, role: PROJECT_ROLE[as] }}
          port={port}
          memos={<StudyMemos memos={memos} canEdit={as !== 'reader'} />}
        />
      </Page>
    </ResearcherScope>
  );
}

export default function DevOverviewPage() {
  return (
    <Suspense>
      <DevOverview />
    </Suspense>
  );
}
