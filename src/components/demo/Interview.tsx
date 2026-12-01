import { useRef, useState } from 'react';
import {
  Button, Code, Coordinate, Empty, ENDING_WORDS, Facts, Field, Mark, MarkNote,
  Memo, Section, Transcript, Turn, useFocusNext, type MarkedBy,
} from '@/components/ui';
import { EvidenceCitation } from './EvidenceCitation';
import { BRANCHES, MAYA_NUMBER } from './maya';
import type { DemoInterview, DemoPassage } from './records';
import { DEMO_DATE, DEMO_RESEARCHER } from './study';
import type { DemoSession } from './useDemo';

export function DemoInterviewDetail({ demo, interview }: { demo: DemoSession; interview: DemoInterview }) {
  const { number, participant, reference, ending, path, reading } = interview;
  const { tracedTurn } = demo.researcher;
  const { codebook } = demo.study.protocol;

  return (
    <>
      <p className="mt-4">
        <Facts items={[
          `Interview ${number}`,
          participant,
          ENDING_WORDS[ending],
          <Coordinate key="reference">{reference}</Coordinate>,
          path && `Path: ${BRANCHES[path].label}`,
        ]} />
      </p>
      <Section id="demo-reading" title="Reading and citation trace">
        {reading ? (
          <div className="max-w-measure space-y-4">
            <h3 className="text-heading text-ink-900">{reading.theme}</h3>
            <p className="text-prose text-ink-900">{reading.summary}</p>
            <p>
              {reading.interpretation}{' '}
              <EvidenceCitation
                label={`t.${reading.evidenceTurn}`}
                interview={interview}
                turn={reading.evidenceTurn}
                initiallyOpen={number === MAYA_NUMBER}
              />
            </p>
            {reading.hypothesis ? (
              <div>
                <h3 className="text-body font-bold text-ink-900">Follow-up question to test</h3>
                <p className="mt-1">{reading.hypothesis}</p>
              </div>
            ) : null}
            {reading.nuance ? (
              <div>
                <h3 className="text-body font-bold text-ink-900">Nuance worth keeping</h3>
                <p className="mt-1">{reading.nuance}</p>
              </div>
            ) : null}
          </div>
        ) : <Empty>No reading yet.</Empty>}
      </Section>
      <Section id="demo-passages" title="Passages and transcript">
        <Transcript className="pt-2">
          {interview.turns.map((turn, index) => {
            const turnNumber = index + 1;
            const passage = interview.passages.find((entry) => entry.turn === turnNumber);
            const by = passage && markedBy(passage);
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
        interview={interview}
        text={demo.workspace.memoDrafts[number] ?? ''}
        onDraft={(text) => demo.draftMemo(number, text)}
        onAdd={(text) => demo.addMemo(number, text)}
      />
    </>
  );
}

function markedBy(passage: DemoPassage): MarkedBy {
  if (passage.source === 'person') return { kind: 'person', name: DEMO_RESEARCHER };
  return passage.kept
    ? { kind: 'model', decision: { kind: 'kept', name: DEMO_RESEARCHER } }
    : { kind: 'model' };
}

function PassageNote({ passage, by, proposed, onToggle }: {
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
          {passage.kept ? 'Undo keep' : 'Keep suggestion'}
        </Button>
      ) : undefined}
    >
      {passage.source === 'person' ? <Memo author={DEMO_RESEARCHER} at={DEMO_DATE}>{passage.memo}</Memo> : null}
    </MarkNote>
  );
}

function InterviewMemos({ interview, text, onDraft, onAdd }: {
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
        {interview.memos.map((memo, index) => <Memo key={index} author={DEMO_RESEARCHER} at={memo.at}>{memo.text}</Memo>)}
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (!text.trim()) return;
          focusAdded(null);
          onAdd(text);
          setShowAdded(true);
        }}>
          <Field label="Memo" voice="words">
            <textarea value={text} onChange={(event) => { onDraft(event.target.value); setShowAdded(false); }} />
          </Field>
          <div className="flex flex-wrap items-baseline gap-x-5">
            <Button type="submit" variant="quiet" disabled={!text.trim()}>Add memo</Button>
            {showAdded ? <p ref={outcome} tabIndex={-1}>Memo added.</p> : null}
          </div>
        </form>
      </div>
    </Section>
  );
}
