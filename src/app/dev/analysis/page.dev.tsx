'use client';

// Development only: the 6.0 Analysis place on synthetic records, for visual
// inspection and screenshots (`?fixture=day60|deleted|empty|mixed&as=owner|editor|reader`).
// `next build` ignores `.dev.tsx` routes (next.config.js).

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DevAnalysis } from './DevAnalysis';
import { ROLES, type As, type Fixture } from './fixtures';

const FIXTURES: Record<Fixture, true> = { day60: true, deleted: true, empty: true, mixed: true };

function Named() {
  const params = useSearchParams();
  const requested = params.get('fixture') ?? '';
  const fixture: Fixture = requested in FIXTURES ? (requested as Fixture) : 'day60';
  const role = params.get('as') ?? '';
  const as: As = role in ROLES ? (role as As) : 'owner';
  return <DevAnalysis key={`${fixture}-${as}`} fixture={fixture} as={as} />;
}

export default function DevAnalysisPage() {
  return (
    <Suspense>
      <Named />
    </Suspense>
  );
}
