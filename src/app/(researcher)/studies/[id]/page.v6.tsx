'use client';

// The 6.0 Overview. `/studies/[id]` is the 5.x study page's until the
// switch-over, which renames this file to page.tsx over that one.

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
