import { useRef, useState } from 'react';
import {
  Button, Code, Coordinate, Empty, ENDING_WORDS, Facts, Field, Mark, MarkNote, Memo, Outcome, Section, Transcript, Turn,
  type MarkedBy, useFocusNext, useOutcome,
} from '@/components/ui';
import { S as APS } from '@/components/analysisProtocol/strings';
import { REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { EvidenceCitation } from './EvidenceCitation';
import { DemoReadingView } from './Reading';
import type { DemoContrastingReading, DemoInterview, DemoPassage } from './records';
import { contrastingReadingFor } from './run';
import type { DemoScript } from './script';
import { S as MS } from '@/components/memos/strings';
import { S as PaS } from '@/components/passages/strings';
import type { DemoSession } from './useDemo';

export function DemoInterviewDetail({ demo, interview }: { demo: DemoSession; interview: DemoInterview }) {
  const { number, participant, reference, ending, path, reading } = interview;
  const { script } = demo;
  const { tracedTurn } = demo.researcher;
  const { protocol: { codebook }, version } = demo.study;
  const heldCodebook = new Set(codebook.map((entry) => entry.trim()));
  const visitor = script.participant.number;
  const readingHeading = useRef<HTMLHeadingElement>(null);
  const focusReading = useFocusNext(() => readingHeading.current);

  return (
    <>
      <p className="mt-4">
        <Facts items={[
          `Interview ${number}`,
          participant,
          ENDING_WORDS[ending],
          <Coordinate key="reference">{reference}</Coordinate>,
          path && `Path: ${script.branches[path].label}`,
        ]} />
      </p>
      <Section id="demo-reading" title="Reading and citation trace">
        {reading ? (
          <div className="space-y-10">
            <DemoReadingView
              interview={interview}
              reading={reading}
              visitor={visitor}
              initiallyOpen={number === visitor}
              heading="h3"
              headingRef={readingHeading}
            />
            <ReadingComparison demo={demo} interview={interview} />
          </div>
        ) : (
          <Empty action={interview.source === 'imported' ? (
            <Button type="button" variant="quiet" onClick={() => {
              focusReading(null);
              demo.runInterviewReading(number);
            }}>
              Get pre-written reading
            </Button>
          ) : undefined}>
            No reading yet.
          </Empty>
        )}
      </Section>
      <Section id="demo-passages" title="Passages and transcript">
        <Transcript className="pt-2">
          {interview.turns.map((turn, index) => {
            const turnNumber = index + 1;
            const passage = interview.passages.find((entry) => entry.turn === turnNumber);
            const by = passage && markedBy(passage, script.researcher);
            const traced = tracedTurn === turnNumber;
            return (
              <Turn
                key={turnNumber}
                speaker={turn.speaker}
                turnIndex={turnNumber}
                showCoordinate
                traced={traced}
                tabIndex={traced ? -1 : undefined}
                data-testid={traced ? 'demo-evidence-turn' : undefined}
                className="outline-offset-4"
                notes={passage && by ? (
                  <PassageNote
                    script={script}
                    passage={passage}
                    by={by}
                    proposed={!heldCodebook.has(passage.code.trim())}
                    added={`${APS.codebook.promoted(passage.code)} Saved as version ${version.number + 1}.`}
                    onToggle={() => demo.toggleSuggestion(number, turnNumber)}
                    onAdd={() => demo.promoteCodeToCodebook(passage.code)}
                  />
                ) : undefined}
              >
                {by ? <Mark by={by}>{turn.text}</Mark> : turn.text}
              </Turn>
            );
          })}
        </Transcript>
      </Section>
      <InterviewMemos
        researcher={script.researcher}
        interview={interview}
        text={demo.workspace.memoDrafts[number] ?? ''}
        onDraft={(text) => demo.draftMemo(number, text)}
        onAdd={(text) => demo.addMemo(number, text)}
      />
    </>
  );
}

function markedBy(passage: DemoPassage, researcher: string): MarkedBy {
  if (passage.source === 'person') return { kind: 'person', name: researcher };
  return passage.kept
    ? { kind: 'model', decision: { kind: 'kept', name: researcher } }
    : { kind: 'model' };
}

function PassageNote({ script, passage, by, proposed, added, onToggle, onAdd }: {
  script: DemoScript;
  passage: DemoPassage;
  by: MarkedBy;
  proposed: boolean;
  /** What is said once the passage's code joins the codebook. */
  added: string;
  onToggle: () => void;
  onAdd: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const focusAction = useFocusNext(() => trigger.current);
  const { said, say, clear, ref } = useOutcome<{ words: string }>();
  const suggested = passage.source === 'model';
  return (
    <MarkNote
      by={by}
      code={<Code label={passage.code} proposed={proposed} />}
      reason={suggested ? passage.reason : undefined}
      actions={suggested || proposed || said ? (
        <>
          {suggested ? (
            <Button
              ref={trigger}
              type="button"
              variant="text"
              onClick={() => {
                focusAction(null);
                clear();
                onToggle();
              }}
            >
              {passage.kept ? 'Undo keep' : PaS.note.keep}
            </Button>
          ) : null}
          {proposed ? (
            <Button type="button" variant="text" onClick={() => {
              say({ words: added });
              onAdd();
            }}>
              {APS.codebook.addToCodebook}
            </Button>
          ) : null}
          {said ? <Outcome ref={ref} size="meta">{said.words}</Outcome> : null}
        </>
      ) : undefined}
    >
      {passage.source === 'person' ? <Memo author={script.researcher} at={script.date}>{passage.memo}</Memo> : null}
    </MarkNote>
  );
}

/**
 * A second reading of the interview by another model, set beside the first
 * by the passages each suggested ("Both marked", "Only <model>"), never by
 * which reading is better. Each turn traces to the transcript.
 */
function ReadingComparison({ demo, interview }: { demo: DemoSession; interview: DemoInterview }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useFocusNext(() => heading.current);
  const available = contrastingReadingFor(demo.script, interview);
  if (!available) return null;

  const contrast = interview.contrastingReading;
  if (!contrast) {
    return (
      <Button type="button" variant="quiet" data-testid="demo-compare-reading" onClick={() => {
        focusHeading(null);
        demo.runContrastingReading(interview.number);
      }}>
        {`${PaS.reading.compare.choose} ${available.model}`}
      </Button>
    );
  }

  return (
    <section aria-labelledby="demo-comparison-heading" className="max-w-measure space-y-4">
      <div className="space-y-1">
        <h3 ref={heading} id="demo-comparison-heading" tabIndex={-1} className="text-heading text-ink-900">
          {`${PaS.reading.compare.title} ${contrast.model}`}
        </h3>
        <p>
          <Facts items={['Reading model', <Coordinate key="model">{contrast.model}</Coordinate>, `${REASONING_EFFORT_LABELS[contrast.effort]} thinking`]} />
        </p>
        <p className="text-meta text-ink-500">Pre-written for this demo. No model wrote this reading.</p>
      </div>
      <MarkedByEach demo={demo} interview={interview} contrast={contrast} />
      <h4 className="text-body font-bold text-ink-900">{contrast.theme}</h4>
      <p className="text-prose text-ink-900">{contrast.summary}</p>
      <p>
        {contrast.interpretation}{' '}
        <EvidenceCitation
          label={`t.${contrast.evidenceTurn}`}
          interview={interview}
          visitor={demo.script.participant.number}
          turn={contrast.evidenceTurn}
        />
      </p>
    </section>
  );
}

/** Which turns each reading suggested a passage at, with the code each gave. */
function MarkedByEach({ demo, interview, contrast }: {
  demo: DemoSession;
  interview: DemoInterview;
  contrast: DemoContrastingReading;
}) {
  const { codebook } = demo.study.protocol;
  const heldCodebook = new Set(codebook.map((entry) => entry.trim()));
  const firstModel = interview.readingMeta?.model ?? 'the first reading';
  // Two readings by one model are told apart by their order.
  const [first, second] = firstModel === contrast.model
    ? [`${firstModel}, reading 1`, `${contrast.model}, reading 2`]
    : [firstModel, contrast.model];
  const firstMarks = new Map(interview.passages.flatMap((passage) => passage.source === 'model' ? [[passage.turn, passage.code] as const] : []));
  const secondMarks = new Map([[contrast.markedTurn, contrast.markedCode]]);
  const turns = [...new Set([...firstMarks.keys(), ...secondMarks.keys()])].sort((a, b) => a - b);
  const code = (label: string) => <Code key={label} label={label} proposed={!heldCodebook.has(label.trim())} />;

  return (
    <ul aria-label="Passages each reading suggested" className="space-y-2">
      {turns.map((turn) => {
        const a = firstMarks.get(turn);
        const b = secondMarks.get(turn);
        const who = a && b ? PaS.reading.compare.both : `${PaS.reading.compare.only} ${a ? first : second}`;
        const codes = a && b
          ? a === b ? code(a) : <span key="codes">{first}: {code(a)}; {second}: {code(b)}</span>
          : code((a ?? b)!);
        return (
          <li key={turn}>
            <Facts items={[
              who,
              <Button key="turn" type="button" variant="text" aria-label={`t.${turn}, trace in transcript`} onClick={() => demo.openInterview(interview.number, turn)}>
                <Coordinate className="text-inherit">t.{turn}</Coordinate>
              </Button>,
              codes,
            ]} />
          </li>
        );
      })}
    </ul>
  );
}

function InterviewMemos({ researcher, interview, text, onDraft, onAdd }: {
  researcher: string;
  interview: DemoInterview;
  text: string;
  onDraft: (text: string) => void;
  onAdd: (text: string) => void;
}) {
  const [showAdded, setShowAdded] = useState(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  const focusAdded = useFocusNext(() => outcome.current);

  return (
    <Section id="demo-memos" title="Interview memos">
      <div className="max-w-measure space-y-4">
        {interview.memos.map((memo, index) => <Memo key={index} author={researcher} at={memo.at}>{memo.text}</Memo>)}
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          focusAdded(null);
          onAdd(text);
          setShowAdded(true);
        }}>
          <Field label={MS.field} voice="words">
            <textarea value={text} onChange={(event) => { onDraft(event.target.value); setShowAdded(false); }} />
          </Field>
          <div className="flex flex-wrap items-baseline gap-x-5">
            <Button type="submit" variant="quiet" disabled={!text.trim()}>{MS.add}</Button>
            {showAdded ? <Outcome ref={outcome}>{MS.saved}</Outcome> : null}
          </div>
        </form>
      </div>
    </Section>
  );
}
