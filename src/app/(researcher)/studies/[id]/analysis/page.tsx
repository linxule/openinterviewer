'use client';

import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';
import { AnalysisPlace, composeAnalysisPort, type AnalysisPlacePort } from '@/components/studyAnalysis';

export default function AnalysisPage() {
  const ports = usePorts();
  const analysisPort = composeAnalysisPort(
    ports as typeof ports & { analysis?: AnalysisPlacePort },
  );
  return (
    <StudyPlace place="analysis">
      {({ frame, person, found, project, refresh }) => (
        <AnalysisPlace
          frame={frame}
          person={person}
          found={found}
          projectId={project.id}
          port={analysisPort}
          interviewsHref={`/studies/${frame.studyId}/interviews`}
          onRefreshStudy={refresh}
        />
      )}
    </StudyPlace>
  );
}
