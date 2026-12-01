'use client';

// Study Overview (/studies/[id]).

import { Memos } from '@/components/memos/Memos';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';
import { S } from '@/components/shell/strings';
import { OverviewPlace } from '@/components/study/OverviewPlace';

export default function OverviewPage() {
  const { overview, interviews } = usePorts();
  return (
    <StudyPlace place="overview">
      {({ frame, person, found, refresh }) => (
        <OverviewPlace
          frame={frame}
          found={found}
          refresh={refresh}
          port={overview}
          memos={
            <Memos
              port={interviews}
              studyId={frame.studyId}
              target={{ kind: 'study' }}
              person={person}
              canWrite={frame.role !== 'read'}
              layout={{ kind: 'section', id: 'memos', title: S.studyMemos }}
            />
          }
        />
      )}
    </StudyPlace>
  );
}
