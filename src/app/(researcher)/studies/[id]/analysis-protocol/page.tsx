'use client';

import { AnalysisProtocolPlace } from '@/components/analysisProtocol';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';

export default function AnalysisProtocolPage() {
  const { analysis } = usePorts();
  return (
    <StudyPlace place="analysis-protocol">
      {({ frame, person, found, refresh }) => (
        <AnalysisProtocolPlace
          frame={frame}
          person={person}
          found={found}
          port={analysis}
          interviewsHref={`/studies/${frame.studyId}/interviews`}
          overviewHref={`/studies/${frame.studyId}`}
          onRefreshStudy={refresh}
        />
      )}
    </StudyPlace>
  );
}
