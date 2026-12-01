'use client';

import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';
import { AnalysisPlace } from '@/components/studyAnalysis';

export default function AnalysisPage() {
  const { analysis } = usePorts();
  return (
    <StudyPlace place="analysis">
      {({ frame, person, found, project, refresh }) => (
        <AnalysisPlace
          frame={frame}
          person={person}
          found={found}
          projectId={project.id}
          port={analysis}
          interviewsHref={`/studies/${frame.studyId}/interviews`}
          onRefreshStudy={refresh}
        />
      )}
    </StudyPlace>
  );
}
