import { Choice, Ground } from '@/components/ui';
import { DEMO_FILES, previewFile } from './previewFiles';
import type { DemoSession } from './useDemo';

const FILE_OPTIONS = DEMO_FILES.map((name) => ({ label: name, value: name }));

/** The study's files as a researcher takes them away: on the study's wash, as the archive is in the real Files place. */
export function DemoFiles({ demo }: { demo: DemoSession }) {
  const file = demo.workspace.file;
  const text = previewFile(file, demo.script, demo.study);
  // The visitor's interview in the transcripts, where "Find their words" lands.
  const heading = `## Interview ${demo.script.participant.number}`;
  const at = file === 'transcripts.md' ? text.indexOf(`${heading} · `) : -1;
  return (
    <div className="space-y-4">
      <Choice legend="Preview a file" value={file} options={FILE_OPTIONS} onChange={(value) => demo.changeWorkspace('file', value)} />
      <Ground tone="wash">
        <pre
          aria-label={`${file} preview`}
          tabIndex={0}
          className="overflow-x-auto p-6 font-mono text-meta text-ink-900 sm:p-8"
        >
          {at < 0 ? text : (
            <>
              {text.slice(0, at)}
              <span id="demo-file-visitor" tabIndex={-1}>{heading}</span>
              {text.slice(at + heading.length)}
            </>
          )}
        </pre>
      </Ground>
    </div>
  );
}
