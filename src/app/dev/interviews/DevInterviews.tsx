'use client';

// Development only: the Interviews place on synthetic studies. The address
// names the study, who is looking and the interview, the way the real one
// does: /dev/interviews/day60/editor/12. `?fixture=` picks a named screen.

import { useMemo } from 'react';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import { NightToggle, Page, ResearcherScope } from '@/components/ui';
import { ROLES, shellFor, STUDIES, type As, type StudyName } from './fixtures';
import { memoryPort } from './memoryPort';

export function DevInterviews({ study, as, number }: { study: StudyName; as: As; number: number | null }) {
  const records = useMemo(() => STUDIES[study](), [study]);
  const port = useMemo(() => memoryPort(records, { person: ROLES[as].me, role: ROLES[as].role }), [records, as]);
  const shell = useMemo(() => shellFor(records, as, number), [records, as, number]);
  const href = `/dev/interviews/${study}/${as}`;
  return (
    <ResearcherScope>
      <div className="border-b border-ink-300">
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <span className="text-body font-semibold text-ink-900">OpenInterviewer</span>
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>{ROLES[as].me.name ?? ROLES[as].me.email}</span>
            <NightToggle />
          </span>
        </Page>
      </div>
      <Page className="pb-24 pt-6">
        {number === null
          ? <InterviewsList frame={shell.frame} port={port} href={href} />
          : <InterviewPage {...shell} port={port} href={href} number={number} />}
      </Page>
    </ResearcherScope>
  );
}
