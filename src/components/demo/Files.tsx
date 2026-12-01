import { Choice } from '@/components/ui';
import { DEMO_FILES, previewFile } from './previewFiles';
import type { DemoSession } from './useDemo';

const FILE_OPTIONS = DEMO_FILES.map((name) => ({ label: name, value: name }));

export function DemoFiles({ demo }: { demo: DemoSession }) {
  const file = demo.workspace.file;
  return (
    <div className="space-y-4">
      <Choice legend="Preview a file" value={file} options={FILE_OPTIONS} onChange={(value) => demo.changeWorkspace('file', value)} />
      <pre
        aria-label={`${file} preview`}
        tabIndex={0}
        className="overflow-x-auto bg-paper-1 p-5 font-mono text-meta text-ink-900"
      >
        {previewFile(file, demo.study)}
      </pre>
    </div>
  );
}
