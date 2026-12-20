import { useRef, useState } from 'react';
import {
  Button,
  Code,
  Coordinate,
  Facts,
  Field,
  Outcome,
  Stage,
  useFocusNext,
} from '@/components/ui';
import type { DemoProtocol } from './study';
import type { DemoAnalysisStage, DemoSession } from './useDemo';

export function DemoAnalysisProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, version } = demo.study;
  const { analysisStage, codeDraft } = demo.workspace;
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
    demo.saveVersion();
  }

  const { readingAndComparison } = protocol.models;
  const codebookPreview =
    protocol.codebook.length === 0
      ? 'No codes yet.'
      : `${protocol.codebook.length} ${protocol.codebook.length === 1 ? 'code' : 'codes'} · ${protocol.codebook.slice(0, 3).join(', ')}${protocol.codebook.length > 3 ? '…' : ''}`;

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
        onOpen={() => demo.changeWorkspace('analysisStage', 'codebook')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        onContinue={() => advanceTo('models')}
        headingRef={codebookHeadingRef}
        summary={codebookPreview}
      >
        <Codebook
          codes={protocol.codebook}
          value={codeDraft}
          onChange={(value) => demo.changeWorkspace('codeDraft', value)}
          onAdd={(code) => change({ ...protocol, codebook: [...protocol.codebook, code] })}
        />
      </Stage>

      <Stage
        id="demo-analysis-models"
        step={3}
        title="Analysis models"
        intro="The models used for single-interview readings, cross-interview comparisons, and transcript questions."
        open={analysisStage === 'models'}
        onOpen={() => demo.changeWorkspace('analysisStage', 'models')}
        onClose={() => demo.changeWorkspace('analysisStage', null)}
        headingRef={modelsHeadingRef}
        summary={
          <Facts
            items={[
              'All analysis tasks',
              <Coordinate key="model">{readingAndComparison.name}</Coordinate>,
              `${readingAndComparison.reasoning} reasoning`,
            ]}
          />
        }
      >
        <ul className="space-y-2">
          <li>
            <Facts
              items={[
                'Reading',
                <Coordinate key="reading">{readingAndComparison.name}</Coordinate>,
                `${readingAndComparison.reasoning} reasoning`,
              ]}
            />
          </li>
          <li>
            <Facts
              items={[
                'Comparison',
                <Coordinate key="comparison">{readingAndComparison.name}</Coordinate>,
                `${readingAndComparison.reasoning} reasoning`,
              ]}
            />
          </li>
          <li>
            <Facts
              items={[
                'Ask transcripts',
                <Coordinate key="explore">{readingAndComparison.name}</Coordinate>,
                `${readingAndComparison.reasoning} reasoning`,
              ]}
            />
          </li>
        </ul>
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

function Codebook({
  codes,
  value,
  onChange,
  onAdd,
}: {
  codes: readonly string[];
  value: string;
  onChange: (value: string) => void;
  onAdd: (code: string) => void;
}) {
  const [outcome, setOutcome] = useState('');
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const focusOutcome = useFocusNext(() => outcomeRef.current);
  const code = value.trim();

  return (
    <div className="space-y-4">
      <ul className="space-y-2">
        {codes.map((label) => (
          <li key={label}>
            <Code label={label} />
          </li>
        ))}
      </ul>
      <form
        className="max-w-measure space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!code) return;
          focusOutcome(null);
          if (codes.some((known) => known.toLowerCase() === code.toLowerCase())) {
            setOutcome('That code is already in the codebook.');
            return;
          }
          onAdd(code);
          onChange('');
          setOutcome(`Added “${code}” to the codebook.`);
        }}
      >
        <Field label="New code">
          <input
            value={value}
            onChange={(event) => {
              onChange(event.target.value);
              setOutcome('');
            }}
          />
        </Field>
        <div className="flex flex-wrap items-baseline gap-x-5">
          <Button type="submit" variant="quiet" disabled={!code}>
            Add code
          </Button>
          {outcome ? <Outcome ref={outcomeRef}>{outcome}</Outcome> : null}
        </div>
      </form>
    </div>
  );
}
