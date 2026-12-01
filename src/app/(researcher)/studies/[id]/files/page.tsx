'use client';

import { FilesPlace } from '@/components/files';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts } from '@/components/shell/ports';

export default function FilesPage() {
  const { files } = usePorts();

  return (
    <StudyPlace place="files">
      {({ frame, found, project }) => (
        <FilesPlace frame={frame} found={found} project={project} port={files} />
      )}
    </StudyPlace>
  );
}
