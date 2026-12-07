import { Button, Empty, ENDING_WORDS, Facts, Field, MarkedName, Register, Section } from '@/components/ui';
import { keptPassages, type DemoInterview } from './records';
import type { DemoScript } from './script';
import type { DemoSession } from './useDemo';

export function DemoInterviewRegister({ label, researcher, visitor, interviews, onOpen }: {
  label: string;
  researcher: string;
  /** The number of the interview the visitor gave. */
  visitor: number;
  interviews: readonly DemoInterview[];
  onOpen: (number: number) => void;
}) {
  return (
    <Register label={label}>
      {interviews.map((interview) => {
        const marked = keptPassages(interview).length > 0;
        return (
          <li key={interview.number}>
            <Button
              type="button"
              variant="text"
              data-demo-visitor={interview.number === visitor ? '' : undefined}
              onClick={() => onOpen(interview.number)}
              className="group -mx-3 flex w-[calc(100%+1.5rem)] flex-col items-start gap-0.5 px-3 py-3 text-left outline-offset-[-3px] hover:bg-paper-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
            >
              <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                <span className="text-body font-bold text-ink-900 underline decoration-1 underline-offset-4 group-hover:decoration-2">
                  Interview {interview.number} · {interview.participant}
                </span>
                {marked ? (
                  <span>
                    <span className="sr-only">Marked by </span>
                    <MarkedName>{researcher}</MarkedName>
                  </span>
                ) : null}
              </span>
              <Facts items={[ENDING_WORDS[interview.ending]]} />
            </Button>
          </li>
        );
      })}
    </Register>
  );
}

export function TakeInterviewInvite({ participant, onTake, onSample, place }: {
  participant: DemoScript['participant'];
  onTake: () => void;
  onSample: () => void;
  place: 'overview' | 'interviews';
}) {
  return (
    <Section id="demo-take-interview" title={`Interview ${participant.number} · ${participant.name}`}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <Button type="button" variant="quiet" onClick={onTake}>
          {place === 'overview' ? `Take Interview ${participant.number} as participant` : `Take Interview ${participant.number} on the participant side`}
        </Button>
        <Button type="button" variant="text" onClick={onSample}>
          {place === 'overview' ? `Complete Interview ${participant.number} with sample answers` : `Load ${participant.name}’s completed interview`}
        </Button>
      </div>
    </Section>
  );
}

export function DemoInterviewList({ demo }: { demo: DemoSession }) {
  const query = demo.workspace.search;
  const asked = query.trim().toLowerCase();
  const number = /^(?:interview\s+)?(\d+)$/.exec(asked)?.[1];
  const matches = demo.study.interviews.filter((interview) => {
    if (number !== undefined) return interview.number === Number(number);
    const terms = [interview.participant, interview.reference, ...interview.turns.map((turn) => turn.text)];
    return terms.some((term) => term.toLowerCase().includes(asked));
  });

  return (
    <>
      <Field label="Search interviews" hint="Search by number, participant, reference, or words." className="mb-5 max-w-measure">
        <input type="search" value={query} onChange={(event) => demo.changeWorkspace('search', event.target.value)} />
      </Field>
      {matches.length > 0 ? (
        <DemoInterviewRegister label="Kept interviews" researcher={demo.script.researcher} visitor={demo.script.participant.number} interviews={matches} onOpen={demo.openInterview} />
      ) : <Empty>No interviews match.</Empty>}
      {!demo.kept ? <TakeInterviewInvite place="interviews" participant={demo.script.participant} onTake={demo.takeInterview} onSample={demo.loadSample} /> : null}
    </>
  );
}
