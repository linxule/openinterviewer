import { useRef, useState } from 'react';
import {
  Button,
  Code,
  CONTROL,
  Facts,
  Field,
  Outcome,
  Stage,
  useFocusNext,
  useOutcome,
} from '@/components/ui';
import { S as APS, type AnalysisJob } from '@/components/analysisProtocol/strings';
import { cn } from '@/lib/cn';
import { ANALYSIS_EFFORT } from '@/lib/providers/effort';
import { EditableList } from './EditableList';
import { DemoModelField, ModelShortcuts } from './ModelField';
import type { DemoModelSetting, DemoProtocol } from './study';
import type { DemoAnalysisStage, DemoSession } from './useDemo';

const JOBS = ['reading', 'crossCase', 'explore'] as const satisfies readonly AnalysisJob[];
const JOB_ID_PREFIX: Record<AnalysisJob, string> = {
  reading: 'demo-analysis-reading',
  crossCase: 'demo-analysis-crosscase',
  explore: 'demo-analysis-explore',
};
const SHARED_ID_PREFIX = 'demo-analysis-shared';

function sameModel(a: DemoModelSetting, b: DemoModelSetting): boolean {
  return a.provider === b.provider && a.name === b.name && a.reasoning === b.reasoning;
}

export function DemoAnalysisProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, savedProtocol, version } = demo.study;
  const { analysisStage } = demo.workspace;
  const [showSaved, setShowSaved] = useState(false);
  // Per task stays chosen while the three tasks happen to agree; it is only a way of showing them.
  const [perTask, setPerTask] = useState(false);

  const focusHeadingRef = useRef<HTMLHeadingElement>(null);
  const codebookHeadingRef = useRef<HTMLHeadingElement>(null);
  const modelsHeadingRef = useRef<HTMLHeadingElement>(null);
  const savedOutcomeRef = useRef<HTMLParagraphElement>(null);
  const scope = useRef<HTMLDivElement>(null);

  const focusNext = useFocusNext((to: DemoAnalysisStage | 'saved') => {
    if (to === 'focus') return focusHeadingRef.current;
    if (to === 'codebook') return codebookHeadingRef.current;
    if (to === 'models') return modelsHeadingRef.current;
    return savedOutcomeRef.current;
  });
  const focusControl = useFocusNext((id: string) => scope.current?.querySelector<HTMLElement>(`#${id}`));

  function change(updated: DemoProtocol) {
    setShowSaved(false);
    demo.changeProtocol(updated);
  }

  function advanceTo(next: DemoAnalysisStage) {
    focusNext(next);
    demo.changeWorkspace('analysisStage', next);
  }

  function save() {
    focusNext('saved');
    setShowSaved(true);
    demo.saveVersion('analysis-protocol');
  }

  const { models } = protocol;
  const allSame = sameModel(models.reading, models.crossCase) && sameModel(models.reading, models.explore);
  const split = perTask || !allSame;

  function changeModels(next: Partial<DemoProtocol['models']>) {
    change({ ...protocol, models: { ...models, ...next } });
  }

  function openModelsAt(prefix: string, control: 'model' | 'effort') {
    focusControl(`${prefix}-${control}`);
    demo.changeWorkspace('analysisStage', 'models');
  }

  const nonEmptyCodes = protocol.codebook.map((code) => code.trim()).filter((code) => code.length > 0);
  const codebookPreview =
    nonEmptyCodes.length === 0
      ? 'No codes yet.'
      : `${nonEmptyCodes.length} ${nonEmptyCodes.length === 1 ? 'code' : 'codes'} · ${nonEmptyCodes.slice(0, 3).join(', ')}${nonEmptyCodes.length > 3 ? '…' : ''}`;

  const focusDirty = protocol.readingFocus !== savedProtocol.readingFocus;
  const codebookDirty =
    protocol.codebook.length !== savedProtocol.codebook.length
    || protocol.codebook.some((code, index) => code !== savedProtocol.codebook[index]);
  const modelsDirty = JOBS.some((job) => !sameModel(models[job], savedProtocol.models[job]));

  return (
    <div ref={scope} className="font-sans">
      <p className="mb-8 max-w-measure text-meta text-ink-500">
        Research question: <span className="text-ink-900">{protocol.researchQuestion}</span>
      </p>

      <Stage
        id="demo-reading-focus"
        step={1}
        title="Reading focus and language"
        intro="What each model reading pays attention to in participant turns, and the language of its summary."
        open={analysisStage === 'focus'}
        dirty={focusDirty}
        onOpen={() => demo.changeWorkspace('analysisStage', 'focus')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        onContinue={() => advanceTo('codebook')}
        headingRef={focusHeadingRef}
        summary={protocol.readingFocus.trim() || 'No reading focus set.'}
      >
        <div className="max-w-measure space-y-4">
          <Field label="Reading focus">
            <textarea
              rows={3}
              value={protocol.readingFocus}
              onChange={(event) => change({ ...protocol, readingFocus: event.target.value })}
            />
          </Field>
          <p>
            <Facts items={['Output language', 'English']} />
          </p>
        </div>
      </Stage>

      <Stage
        id="demo-codebook"
        step={2}
        title="Codebook"
        intro="The codes a reading may give a passage. Participants see no change when it changes."
        open={analysisStage === 'codebook'}
        dirty={codebookDirty}
        onOpen={() => demo.changeWorkspace('analysisStage', 'codebook')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        onContinue={() => advanceTo('models')}
        headingRef={codebookHeadingRef}
        summary={codebookPreview}
      >
        <EditableList
          label="Codes"
          items={protocol.codebook}
          name={(code, index) => code.trim() || `code ${index + 1}`}
          addLabel={APS.codebook.add}
          onChange={(codebook) => change({ ...protocol, codebook })}
          renderItem={(index, insertAfter) => (
            <input
              type="text"
              aria-label={`Code ${index + 1}`}
              value={protocol.codebook[index]}
              placeholder={APS.codebook.labelField}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  insertAfter();
                }
              }}
              onChange={(event) => change({
                ...protocol,
                codebook: protocol.codebook.map((code, position) => (position === index ? event.target.value : code)),
              })}
              className={cn(CONTROL, 'min-h-11 min-w-0 flex-1 font-sans text-body font-semibold md:min-h-9')}
            />
          )}
        />
        <ProposedCodes demo={demo} />
      </Stage>

      <Stage
        id="demo-analysis-models"
        step={3}
        title={APS.models.title}
        intro={APS.models.intro}
        open={analysisStage === 'models'}
        dirty={modelsDirty}
        onOpen={() => demo.changeWorkspace('analysisStage', 'models')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        headingRef={modelsHeadingRef}
        summary={split ? (
          <ul className="space-y-1">
            {JOBS.map((job) => (
              <li key={job}>
                <Facts items={[
                  APS.models.taskHeading[job],
                  <ModelShortcuts
                    key="model"
                    task={APS.models.taskHeading[job]}
                    setting={models[job]}
                    onOpen={(control) => openModelsAt(JOB_ID_PREFIX[job], control)}
                  />,
                ]} />
              </li>
            ))}
          </ul>
        ) : (
          <Facts items={[
            'All analysis tasks',
            <ModelShortcuts
              key="model"
              task="analysis"
              setting={models.reading}
              onOpen={(control) => openModelsAt(SHARED_ID_PREFIX, control)}
            />,
          ]} />
        )}
      >
        <div className="max-w-measure space-y-5">
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-body text-ink-900 md:min-h-9">
            <input
              id="demo-analysis-same-model"
              type="checkbox"
              checked={!split}
              onChange={(event) => {
                if (!event.target.checked) {
                  setPerTask(true);
                  return;
                }
                setPerTask(false);
                if (!allSame) changeModels({ crossCase: models.reading, explore: models.reading });
              }}
              className="size-4 accent-action"
            />
            <span>{APS.models.sameCheckbox}</span>
          </label>
          {split ? (
            <div className="space-y-6">
              {JOBS.map((job) => (
                <div key={job} role="group" aria-labelledby={`${JOB_ID_PREFIX[job]}-heading`} className="space-y-2">
                  <h3 id={`${JOB_ID_PREFIX[job]}-heading`} className="text-body font-bold text-ink-900">
                    {APS.models.taskHeading[job]}
                  </h3>
                  <DemoModelField
                    idPrefix={JOB_ID_PREFIX[job]}
                    modelLabel="Model"
                    setting={models[job]}
                    fallbackEffort={ANALYSIS_EFFORT}
                    onChange={(setting) => changeModels({ [job]: setting })}
                  />
                </div>
              ))}
            </div>
          ) : (
            <DemoModelField
              idPrefix={SHARED_ID_PREFIX}
              modelLabel="Model"
              setting={models.reading}
              fallbackEffort={ANALYSIS_EFFORT}
              onChange={(setting) => changeModels({ reading: setting, crossCase: setting, explore: setting })}
            />
          )}
        </div>
      </Stage>

      <div className="mt-10 flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <Button type="button" variant="primary" onClick={save}>
          Save
        </Button>
        {showSaved ? (
          <Outcome ref={savedOutcomeRef}>
            {`Saved as version ${version.number}.`}
          </Outcome>
        ) : null}
      </div>
    </div>
  );
}

/** Codes a reading gave a passage that the codebook does not hold yet, each one click from joining it. */
function ProposedCodes({ demo }: { demo: DemoSession }) {
  const { codebook } = demo.study.protocol;
  const held = new Set(codebook.map((code) => code.trim()));
  const proposed = [...new Set(demo.study.interviews.flatMap((interview) => interview.passages
    .filter((passage) => passage.source === 'model' && !held.has(passage.code.trim()))
    .map((passage) => passage.code)))];
  const { said, say, ref } = useOutcome<{ words: string }>();

  if (proposed.length === 0 && !said) return null;
  return (
    <section aria-labelledby="demo-proposed-codes-heading" className="max-w-measure space-y-3 pt-4">
      <h3 id="demo-proposed-codes-heading" className="text-body font-bold text-ink-900">{APS.codebook.proposedHeading}</h3>
      {proposed.length > 0 ? (
        <ul className="space-y-2">
          {proposed.map((code) => (
            <li key={code} className="flex flex-wrap items-baseline gap-x-4">
              <Code label={code} proposed />
              <Button
                type="button"
                variant="text"
                aria-label={`${APS.codebook.addToCodebook}: ${code}`}
                onClick={() => {
                  say({ words: `${APS.codebook.promoted(code)} Saved as version ${demo.study.version.number + 1}.` });
                  demo.promoteCodeToCodebook(code);
                }}
              >
                {APS.codebook.addToCodebook}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {said ? <Outcome ref={ref} size="meta">{said.words}</Outcome> : null}
    </section>
  );
}
