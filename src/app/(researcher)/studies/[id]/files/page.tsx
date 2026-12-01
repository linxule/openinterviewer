'use client';

import { FilesPlace, type FilesPort } from '@/components/files';
import { StudyPlace } from '@/components/shell/Study';
import { usePorts, type ResearcherPorts } from '@/components/shell/ports';

const unservedDelete = async () => ({ status: 'unavailable' as const });

export default function FilesPage() {
  const ports = usePorts() as ResearcherPorts & { files?: FilesPort };
  const filesPort: FilesPort = ports.files ?? {
    listRevisions: ports.protocol.listRevisions,
    readRevision: ports.protocol.readRevision,
    deleteStudy: unservedDelete,
  };

  return (
    <StudyPlace place="files">
      {({ frame, found, project }) => (
        <FilesPlace frame={frame} found={found} project={project} port={filesPort} />
      )}
    </StudyPlace>
  );
}
