'use client';

// Development only: a named screen of the Interviews place, for people to look
// at and for the screenshot script. `?fixture=empty|early|list|no-reading|marked|timed|v5|unreadable`
// and `&as=owner|editor|reader`. `next build` never sees this file (next.config.js).

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DevInterviews } from './DevInterviews';
import { FIXTURES, ROLES, type As, type Fixture } from './fixtures';

function Named() {
  const params = useSearchParams();
  const requested = params.get('fixture') ?? '';
  const fixture: Fixture = requested in FIXTURES ? requested as Fixture : 'list';
  const role = params.get('as') ?? '';
  const as: As = role in ROLES ? role as As : 'owner';
  return <DevInterviews key={`${fixture}-${as}`} {...FIXTURES[fixture]} as={as} />;
}

export default function DevInterviewsPage() {
  return (
    <Suspense>
      <Named />
    </Suspense>
  );
}
