import { Suspense } from 'react';
import StudySetup from '@/components/StudySetup';

function SetupLoading() {
  return <p className="py-16 font-sans text-[15px] text-ink-500">Loading…</p>;
}

export default async function SetupPage() {
  return (
    <Suspense fallback={<SetupLoading />}>
      <StudySetup />
    </Suspense>
  );
}
