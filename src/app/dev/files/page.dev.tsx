'use client';

// Development-only view of the Files place on synthetic studies:
// `/dev/files?fixture=day10|day60|day1&as=owner|editor|reader`.

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { FilesPlace } from '@/components/files';
import { NightToggle, Page, ResearcherScope, Wordmark } from '@/components/ui';
import {
  buildFilesFixture,
  FIXTURES,
  PERSON,
  ROLES,
  type FilesFixture,
  type FixtureRole,
} from './fixtures';

const OPENED_AT = Date.UTC(2026, 11, 2, 14, 30, 0);

function pick<T extends string>(allowed: readonly T[], value: string | null, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function DevFiles() {
  const params = useSearchParams();
  const fixture = pick<FilesFixture>(FIXTURES, params.get('fixture'), 'day10');
  const as = pick<FixtureRole>(ROLES, params.get('as'), 'owner');
  const bundle = useMemo(() => buildFilesFixture(fixture, as, OPENED_AT), [fixture, as]);

  return (
    <ResearcherScope>
      <div className="border-b border-ink-300">
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <Wordmark />
          <span className="flex items-center gap-4">
            <span className="text-meta text-ink-500">{PERSON[as].name}</span>
            <NightToggle />
          </span>
        </Page>
      </div>
      <Page className="py-8">
        <FilesPlace
          key={`${fixture}-${as}`}
          frame={bundle.frame}
          found={bundle.found}
          project={bundle.project}
          port={bundle.port}
          download={bundle.download}
        />
      </Page>
    </ResearcherScope>
  );
}

export default function DevFilesPage() {
  return (
    <Suspense>
      <DevFiles />
    </Suspense>
  );
}
