'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';

function Interviews() {
  const { interviews } = usePorts();
  const importAsked = useSearchParams().get('import') === '1';
  return (
    <StudyPlace place="interviews">
      {({ frame, found }) => (
        <InterviewsList
          frame={frame}
          defaultLanguage={found.current.protocol.languages[0]}
          port={interviews}
          href={`/studies/${frame.studyId}/interviews`}
          initialImportOpen={frame.role !== 'read' && importAsked}
        />
      )}
    </StudyPlace>
  );
}

export default function InterviewsPage() {
  return (
    <Suspense>
      <Interviews />
    </Suspense>
  );
}
