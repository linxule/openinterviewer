'use client';

// Development only: the Analysis protocol place on synthetic studies, for
// visual inspection and screenshot verification
// (`?fixture=empty|imported|day60&as=owner|editor|reader&someone-first`).
// `next build` ignores `.dev.tsx` routes (`next.config.js`).

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { AnalysisProtocolPlace } from '@/components/analysisProtocol';
import { Page, ResearcherScope, ThemeChoice, Wordmark } from '@/components/ui';
import {
  ANALYSIS_PROTOCOL_FIXTURES,
  buildAnalysisProtocolSetup,
  ROLES,
  type AnalysisProtocolFixture,
  type As,
} from './fixtures';

function DevAnalysisProtocolInner() {
  const params = useSearchParams();
  const rawFixture = params.get('fixture') ?? '';
  const fixture: AnalysisProtocolFixture = (ANALYSIS_PROTOCOL_FIXTURES as readonly string[]).includes(rawFixture)
    ? (rawFixture as AnalysisProtocolFixture)
    : 'day60';
  const rawRole = params.get('as') ?? '';
  const as: As = rawRole in ROLES ? (rawRole as As) : 'owner';
  const someoneFirst = params.has('someone-first');

  const setup = useMemo(
    () => buildAnalysisProtocolSetup(fixture, as, { someoneFirst }),
    [as, fixture, someoneFirst],
  );

  return (
    <ResearcherScope>
      <div>
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <Wordmark />
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>{ROLES[as].me.name ?? ROLES[as].me.email}</span>
            <ThemeChoice />
          </span>
        </Page>
      </div>
      <Page className="pb-24 pt-6">
        <AnalysisProtocolPlace
          key={`${fixture}-${as}-${someoneFirst}`}
          frame={setup.frame}
          person={ROLES[as].me}
          found={setup.initialFound}
          port={setup.controller.port}
          interviewsHref={`/dev/interviews/day60/${as}`}
          overviewHref={`/dev/overview?as=${as}`}
          drafts={null}
        />
      </Page>
    </ResearcherScope>
  );
}

export default function DevAnalysisProtocolPage() {
  return (
    <Suspense>
      <DevAnalysisProtocolInner />
    </Suspense>
  );
}
