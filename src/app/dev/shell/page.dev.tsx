'use client';

// Development only: the researcher's shell, the Studies list and a study's
// places on a synthetic installation held in this page's memory, for people to
// look at and for scripts/dev/shell-screenshots.mjs.
//
//   /dev/shell?fixture=none|one|three|empty|stranger|signed-out&as=owner|editor|reader&at=<6.0 address>
//
// `at` is the address being shown (`/studies`, `/studies/study-classroom/interview-protocol`,
// `/studies/new` with `&project=`). Links to those addresses stay on this page,
// so the shell can be walked; everything is forgotten on reload.

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useMemo, type MouseEvent, type ReactNode } from 'react';
import OverviewPage from '@/app/(researcher)/studies/[id]/page';
import AnalysisPage from '@/app/(researcher)/studies/[id]/analysis/page';
import FilesPage from '@/app/(researcher)/studies/[id]/files/page';
import InterviewPage from '@/app/(researcher)/studies/[id]/interviews/[n]/page';
import InterviewsPage from '@/app/(researcher)/studies/[id]/interviews/page';
import InterviewProtocolPage from '@/app/(researcher)/studies/[id]/interview-protocol/page';
import AnalysisProtocolPage from '@/app/(researcher)/studies/[id]/analysis-protocol/page';
import StudiesPage from '@/app/(researcher)/studies/page';
import { NewStudy } from '@/components/shell/NewStudy';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { StudyProvider } from '@/components/shell/Study';
import { PortsProvider } from '@/components/shell/ports';
import { Empty } from '@/components/ui';
import { FIXTURES, ROLES, fixturePorts, type As, type Fixture } from './fixtures';

const PLACE_PAGES: Record<string, ReactNode> = {
  '': <OverviewPage />,
  '/interview-protocol': <InterviewProtocolPage />,
  '/interviews': <InterviewsPage />,
  '/analysis-protocol': <AnalysisProtocolPage />,
  '/analysis': <AnalysisPage />,
  '/files': <FilesPage />,
};

/** The page the researcher layout would render at a 6.0 address. */
function Address({ at, project, onNewStudySaved }: { at: string; project: string | null; onNewStudySaved: (studyId: string, destinationPath?: string) => void }) {
  const interview = useMemo(() => {
    const number = /^\/studies\/[^/]+\/interviews\/([^/]+)$/.exec(at)?.[1];
    return number === undefined ? null : Promise.resolve({ n: number });
  }, [at]);

  if (at === '/studies') return <StudiesPage />;
  if (at === '/studies/new') return <NewStudy projectId={project} onSaved={onNewStudySaved} />;
  const study = /^\/studies\/([^/]+)((?:\/[^/]+)*)$/.exec(at);
  if (study) {
    const [, studyId, rest] = study;
    const page = interview ? <InterviewPage params={interview} /> : PLACE_PAGES[rest];
    if (page) return <StudyProvider key={studyId} studyId={studyId}>{page}</StudyProvider>;
  }
  return <Empty>No 6.0 page of this slice is at {at}.</Empty>;
}

function DevShell() {
  const router = useRouter();
  const params = useSearchParams();
  const requested = params.get('fixture');
  const fixture: Fixture = FIXTURES.includes(requested as Fixture) ? (requested as Fixture) : 'three';
  const role = params.get('as');
  const as: As = ROLES.includes(role as As) ? (role as As) : 'owner';
  const at = params.get('at') ?? '/studies';
  const ports = useMemo(() => fixturePorts(fixture, as), [fixture, as]);

  const go = useCallback((address: string) => {
    const [path, query = ''] = address.split('#')[0].split('?');
    const next = new URLSearchParams(query);
    next.set('fixture', fixture);
    next.set('as', as);
    next.set('at', path);
    router.push(`/dev/shell?${next}`);
  }, [router, fixture, as]);

  // A link to another researcher address shows that address here.
  const stayHere = (event: MouseEvent) => {
    const anchor = (event.target as Element).closest('a');
    const href = anchor?.getAttribute('href');
    if (!href?.startsWith('/') || href.startsWith('/api/') || anchor?.hasAttribute('download')) return;
    event.preventDefault();
    go(href);
  };
  const onNewStudySaved = useCallback((studyId: string, destinationPath?: string) => go(destinationPath ?? `/studies/${studyId}/interview-protocol`), [go]);

  return (
    <PortsProvider value={ports}>
      <div onClickCapture={stayHere}>
        <ResearcherShell>
          <Suspense>
            <Address at={at} project={params.get('project')} onNewStudySaved={onNewStudySaved} />
          </Suspense>
        </ResearcherShell>
      </div>
    </PortsProvider>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DevShell />
    </Suspense>
  );
}
