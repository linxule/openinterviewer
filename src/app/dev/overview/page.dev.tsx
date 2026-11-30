'use client';

// Development only: the Overview place on synthetic studies, for people to
// look at and for scripts/dev/overview-screenshots.mjs.
// `?fixture=day1|day10|day60|paused&as=owner|editor|reader`. Changes are kept
// in this page's memory and gone on reload.

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { OverviewPlace, type OverviewPlaceProps } from '@/components/study/OverviewPlace';
import { Button, Empty, Memo, NightToggle, Page, ResearcherScope, Section } from '@/components/ui';
import { FIXTURES, FRAME, PERSON, PROJECT_ROLE, ROLES, fixtureStudy, type Fixture, type FixtureRole, type StudyMemo } from './fixtures';
import { memoryStudy, useShell, type MemoryStudy } from './memoryStudy';

/** The moment the fixtures' days are counted back from. */
const OPENED_AT = Date.now();
const pick = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.includes(value as T) ? value as T : fallback;

/**
 * Stands in for `Memos`, which the Interviews place is building and which
 * owns its whole section: the heading, "Add a memo" for someone who can
 * write, and nothing at all for a reader of a study with no memo.
 */
function StudyMemos({ memos, canWrite }: { memos: StudyMemo[]; canWrite: boolean }) {
  if (memos.length === 0 && !canWrite) return null;
  const add = canWrite ? <Button variant="text">Add a memo</Button> : undefined;
  return (
    <Section id="memos" title="Memos on this study" actions={memos.length > 0 ? add : undefined}>
      {memos.length === 0 ? (
        <Empty action={add}>No memos yet.</Empty>
      ) : (
        <div className="space-y-6">
          {memos.map((memo) => <Memo key={memo.at} author={memo.author} at={memo.at}>{memo.text}</Memo>)}
        </div>
      )}
    </Section>
  );
}

/** The place as the shell renders it: the study read once, handed down, read again on refresh. */
function Opened({ study, ...place }: { study: MemoryStudy } & Omit<OverviewPlaceProps, 'found' | 'refresh'>) {
  return <OverviewPlace {...place} {...useShell(study)} />;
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
          memos={<StudyMemos memos={memos} canWrite={as !== 'reader'} />}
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
