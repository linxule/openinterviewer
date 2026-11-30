'use client';

import { InterviewsList } from '@/components/interviews/InterviewsList';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';

export default function InterviewsPage() {
  const { interviews } = usePorts();
  return (
    <StudyPlace place="interviews">
      {({ frame }) => <InterviewsList frame={frame} port={interviews} href={`/studies/${frame.studyId}/interviews`} />}
    </StudyPlace>
  );
}
