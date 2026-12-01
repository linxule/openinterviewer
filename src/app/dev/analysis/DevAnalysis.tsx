'use client';

import { useMemo } from 'react';
import { AnalysisPlace } from '@/components/studyAnalysis';
import { NightToggle, Page, ResearcherScope, Wordmark } from '@/components/ui';
import { buildDataset, frameFor, ROLES, type As, type Fixture } from './fixtures';
import { createMemoryAnalysisPort } from './memoryPort';

export function DevAnalysis({ fixture, as }: { fixture: Fixture; as: As }) {
  const dataset = useMemo(() => buildDataset(fixture), [fixture]);
  const controller = useMemo(
    () => createMemoryAnalysisPort(dataset, { person: ROLES[as].me, role: ROLES[as].role }),
    [dataset, as],
  );
  const frame = useMemo(() => frameFor(dataset, as), [dataset, as]);

  return (
    <ResearcherScope>
      <div className="border-b border-ink-300">
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <Wordmark />
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>{ROLES[as].me.name ?? ROLES[as].me.email}</span>
            <NightToggle />
          </span>
        </Page>
      </div>
      <Page className="pb-24 pt-6">
        <AnalysisPlace
          frame={frame}
          person={ROLES[as].me}
          found={dataset.found}
          projectId={dataset.projectId}
          port={controller.port}
          interviewsHref={`/dev/interviews/day60/${as}`}
          studyHrefPrefix="/dev/protocol"
        />
      </Page>
    </ResearcherScope>
  );
}
