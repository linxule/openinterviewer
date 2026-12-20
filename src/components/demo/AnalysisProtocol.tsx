import { useRef, useState } from 'react';
import {
  Button,
  CONTROL,
  Coordinate,
  Facts,
  Field,
  ModelEffortField,
  Outcome,
  Stage,
  useFocusNext,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  resolveSupportedEfforts,
} from '@/lib/providers/catalogTypes';
import { ANALYSIS_EFFORT, REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import type { DemoModelSetting, DemoProtocol } from './study';
import type { DemoAnalysisStage, DemoSession } from './useDemo';

// Component-memory-only: built statically from curated provider lists with zero network requests.
const DEMO_MODEL_GROUPS = buildModelGroupsWithCatalog(null);

function sameModel(a: DemoModelSetting, b: DemoModelSetting): boolean {
  return a.provider === b.provider && a.name === b.name && a.reasoning === b.reasoning;
}

export function DemoAnalysisProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, savedProtocol, version } = demo.study;
  const { analysisStage } = demo.workspace;
  const [showSaved, setShowSaved] = useState(false);

  const focusHeadingRef = useRef<HTMLHeadingElement>(null);
  const codebookHeadingRef = useRef<HTMLHeadingElement>(null);
  const modelsHeadingRef = useRef<HTMLHeadingElement>(null);
  const savedOutcomeRef = useRef<HTMLParagraphElement>(null);

  const focusNext = useFocusNext((to: DemoAnalysisStage | 'saved') => {
    if (to === 'focus') return focusHeadingRef.current;
    if (to === 'codebook') return codebookHeadingRef.current;
    if (to === 'models') return modelsHeadingRef.current;
    return savedOutcomeRef.current;
  });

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

  const { reading, crossCase, explore } = protocol.models;
  const savedModels = savedProtocol.models;
  const supportedEfforts = resolveSupportedEfforts(
    null,
    reading.provider,
    reading.name,
  );
  const effortOptions = buildEffortOptions(supportedEfforts);

  const nonEmptyCodes = protocol.codebook.map((code) => code.trim()).filter((code) => code.length > 0);
  const codebookPreview =
    nonEmptyCodes.length === 0
      ? 'No codes yet.'
      : `${nonEmptyCodes.length} ${nonEmptyCodes.length === 1 ? 'code' : 'codes'} · ${nonEmptyCodes.slice(0, 3).join(', ')}${nonEmptyCodes.length > 3 ? '…' : ''}`;

  const focusDirty = protocol.readingFocus !== savedProtocol.readingFocus;
  const codebookDirty =
    protocol.codebook.length !== savedProtocol.codebook.length
    || protocol.codebook.some((code, index) => code !== savedProtocol.codebook[index]);
  const modelsDirty =
    !sameModel(reading, savedModels.reading)
    || !sameModel(crossCase, savedModels.crossCase)
    || !sameModel(explore, savedModels.explore);

  return (
    <div className="font-sans">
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
        <DirectCodebook
          codes={protocol.codebook}
          onChange={(nextCodes) => change({ ...protocol, codebook: nextCodes })}
        />
      </Stage>

      <Stage
        id="demo-analysis-models"
        step={3}
        title="Analysis models"
        intro="The models used for single-interview readings, cross-interview comparisons, and transcript questions."
        open={analysisStage === 'models'}
        dirty={modelsDirty}
        onOpen={() => demo.changeWorkspace('analysisStage', 'models')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        headingRef={modelsHeadingRef}
        summary={
          <Facts
            items={[
              'All analysis tasks',
              <Coordinate key="model">{reading.name}</Coordinate>,
              `${REASONING_EFFORT_LABELS[reading.reasoning]} thinking`,
            ]}
          />
        }
      >
        <div className="max-w-measure">
          <ModelEffortField
            idPrefix="demo-analysis-shared"
            modelLabel="Model"
            effortLabel="Thinking"
            provider={reading.provider}
            model={reading.name}
            effort={reading.reasoning}
            groups={DEMO_MODEL_GROUPS}
            efforts={effortOptions}
            defaultModelForProvider={(provider) => DEFAULT_MODEL_BY_PROVIDER[provider]}
            onModelChange={({ provider, model }) => {
              const nextSupported = resolveSupportedEfforts(null, provider, model);
              const nextEffort = coerceEffortForModel(
                reading.reasoning,
                nextSupported,
                ANALYSIS_EFFORT,
              );
              const nextSetting: DemoModelSetting = { provider, name: model, reasoning: nextEffort };
              change({
                ...protocol,
                models: {
                  ...protocol.models,
                  reading: nextSetting,
                  crossCase: nextSetting,
                  explore: nextSetting,
                },
              });
            }}
            onEffortChange={(effort) => {
              const nextSetting: DemoModelSetting = { ...reading, reasoning: effort };
              change({
                ...protocol,
                models: {
                  ...protocol.models,
                  reading: nextSetting,
                  crossCase: nextSetting,
                  explore: nextSetting,
                },
              });
            }}
          />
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

type DemoCodeFocus =
  | { kind: 'input'; index: number }
  | { kind: 'move'; index: number; dir: 'up' | 'down' }
  | { kind: 'add' };

function DirectCodebook({
  codes,
  onChange,
}: {
  codes: readonly string[];
  onChange: (nextCodes: readonly string[]) => void;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const listRootRef = useRef<HTMLOListElement>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const focusNext = useFocusNext<DemoCodeFocus>((req) => {
    if (req.kind === 'add') return addButtonRef.current;
    if (req.kind === 'move') {
      const row = listRootRef.current?.querySelector<HTMLElement>(`li[data-index="${req.index}"]`);
      return (
        row?.querySelector<HTMLElement>(`[data-focus="${req.dir}"]`)
        ?? inputRefs.current[req.index]
        ?? null
      );
    }
    return inputRefs.current[req.index] ?? null;
  });

  const appendCode = (afterIndex?: number) => {
    const insertAt = afterIndex === undefined ? codes.length : afterIndex + 1;
    const next = [...codes.slice(0, insertAt), '', ...codes.slice(insertAt)];
    onChange(next);
    setActiveIndex(insertAt);
    focusNext({ kind: 'input', index: insertAt });
  };

  const removeCode = (index: number) => {
    const next = codes.filter((_, idx) => idx !== index);
    onChange(next);
    if (next.length > 0) {
      const nextFocus = Math.min(index, next.length - 1);
      setActiveIndex(nextFocus);
      focusNext({ kind: 'input', index: nextFocus });
    } else {
      setActiveIndex(null);
      focusNext({ kind: 'add' });
    }
  };

  const moveCode = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= codes.length) return;
    const next = [...codes];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
    setActiveIndex(target);
    focusNext({ kind: 'move', index: target, dir: delta < 0 ? 'up' : 'down' });
  };

  return (
    <div className="max-w-measure space-y-4">
      {codes.length > 0 ? (
        <ol ref={listRootRef} aria-label="Codes" className="space-y-3">
          {codes.map((label, index) => {
            const isActive = activeIndex === index;
            return (
              <li
                key={index}
                data-index={index}
                onFocusCapture={() => setActiveIndex(index)}
                className="group space-y-1.5"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    ref={(node) => {
                      inputRefs.current[index] = node;
                    }}
                    type="text"
                    aria-label={`Code ${index + 1}`}
                    value={label}
                    placeholder="Code name"
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter'
                        && !event.shiftKey
                        && !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        appendCode(index);
                      }
                    }}
                    onChange={(event) =>
                      onChange(codes.map((entry, idx) => (idx === index ? event.target.value : entry)))
                    }
                    className={cn(CONTROL, 'min-h-11 min-w-0 flex-1 font-sans text-body font-semibold md:min-h-9')}
                  />
                  <div
                    className={cn(
                      'flex flex-wrap items-baseline gap-x-3',
                      !isActive && '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity',
                    )}
                  >
                    {index > 0 ? (
                      <Button
                        type="button"
                        variant="text"
                        data-focus="up"
                        aria-label={`Move ${label.trim() || `code ${index + 1}`} up`}
                        onClick={() => moveCode(index, -1)}
                      >
                        Move up
                      </Button>
                    ) : null}
                    {index < codes.length - 1 ? (
                      <Button
                        type="button"
                        variant="text"
                        data-focus="down"
                        aria-label={`Move ${label.trim() || `code ${index + 1}`} down`}
                        onClick={() => moveCode(index, 1)}
                      >
                        Move down
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="text"
                      aria-label={`Remove ${label.trim() || `code ${index + 1}`}`}
                      onClick={() => removeCode(index)}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      <div>
        <Button ref={addButtonRef} type="button" variant="quiet" onClick={() => appendCode()}>
          + Add code
        </Button>
      </div>
    </div>
  );
}
