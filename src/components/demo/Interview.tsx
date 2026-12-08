import { useRef, useState } from 'react';
import { Button, Code, Coordinate, Empty, ENDING_WORDS, Facts, Field, Mark, MarkNote, Memo, Outcome, Section, Transcript, Turn, type MarkedBy, useFocusNext } from '@/components/ui';
import { DemoReadingView } from './Reading';
import type { DemoInterview, DemoPassage } from './records';
import type { DemoScript } from './script';
import { S as MS } from '@/components/memos/strings';
import { S as PaS } from '@/components/passages/strings';
import type { DemoSession } from './useDemo';

export function DemoInterviewDetail({ demo, interview }: { demo: DemoSession; interview: DemoInterview }) {
  const { number, participant, reference, ending, path, reading } = interview;
  const { script } = demo;
  const { tracedTurn } = demo.researcher;
  const { codebook } = demo.study.protocol;
  const visitor = script.participant.number;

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
          <DemoReadingView interview={interview} reading={reading} visitor={visitor} initiallyOpen={number === visitor} heading="h3" />
        ) : <Empty>No reading yet.</Empty>}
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
                    proposed={!codebook.includes(passage.code)}
                    onToggle={() => demo.toggleSuggestion(number, turnNumber)}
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

function PassageNote({ script, passage, by, proposed, onToggle }: {
  script: DemoScript;
  passage: DemoPassage;
  by: MarkedBy;
  proposed: boolean;
  onToggle: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const focusAction = useFocusNext(() => trigger.current);
  return (
    <MarkNote
      by={by}
      code={<Code label={passage.code} proposed={proposed} />}
      reason={passage.source === 'model' ? passage.reason : undefined}
      actions={passage.source === 'model' ? (
        <Button
          ref={trigger}
          type="button"
          variant="text"
          onClick={() => {
            focusAction(null);
            onToggle();
          }}
        >
          {passage.kept ? 'Undo keep' : PaS.note.keep}
        </Button>
      ) : undefined}
    >
      {passage.source === 'person' ? <Memo author={script.researcher} at={script.date}>{passage.memo}</Memo> : null}
    </MarkNote>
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
