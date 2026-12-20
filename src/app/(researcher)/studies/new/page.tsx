'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback } from 'react';
import { NewStudy } from '@/components/shell/NewStudy';

function NewStudyInProject() {
  const router = useRouter();
  const projectId = useSearchParams().get('project');
  const onSaved = useCallback(
    (_studyId: string, destinationPath: string) => router.replace(destinationPath),
    [router],
  );
  return <NewStudy projectId={projectId} onSaved={onSaved} />;
}

export default function NewStudyPage() {
  return (
    <Suspense>
      <NewStudyInProject />
    </Suspense>
  );
}
