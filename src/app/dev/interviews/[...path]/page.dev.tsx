'use client';

// Development only: the Interviews place at an address shaped like the real
// one, so its own links work: /dev/interviews/<study>/<as> is the list and
// /dev/interviews/<study>/<as>/<number> an interview.

import { use } from 'react';
import { DevInterviews } from '../DevInterviews';
import { ROLES, STUDIES, type As, type StudyName } from '../fixtures';

export default function DevInterviewsAt({ params }: { params: Promise<{ path: string[] }> }) {
  const [study = '', role = '', number] = use(params).path;
  return (
    <DevInterviews
      key={`${study}-${role}-${number}`}
      study={study in STUDIES ? study as StudyName : 'day60'}
      as={role in ROLES ? role as As : 'owner'}
      number={number ? Number(number) : null}
    />
  );
}
