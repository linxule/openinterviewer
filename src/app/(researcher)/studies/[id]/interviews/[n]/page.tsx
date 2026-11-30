'use client';

import { notFound } from 'next/navigation';
import { use } from 'react';
import { InterviewPage as Interview } from '@/components/interviews/InterviewPage';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';
import { S } from '@/components/shell/strings';

export default function InterviewPage({ params }: { params: Promise<{ n: string }> }) {
  const { n } = use(params);
  const { interviews } = usePorts();
  // An interview's address is its stored number.
  if (!/^[1-9]\d{0,8}$/.test(n)) notFound();
  return (
    <StudyPlace place="interviews" heading={S.interview(Number(n))}>
      {({ frame, person, found, refresh }) => (
        <Interview
          frame={frame}
          person={person}
          found={found}
          refresh={refresh}
          port={interviews}
          href={`/studies/${frame.studyId}/interviews`}
          number={Number(n)}
        />
      )}
    </StudyPlace>
  );
}
