import { Button, Empty, ENDING_WORDS, Field, Register, RegisterRow, Section } from '@/components/ui';
import { keptPassages, type DemoInterview } from './records';
import type { DemoScript } from './script';
import { S as IS } from '@/components/interviews/strings';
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
      {interviews.map((interview) => (
        <RegisterRow
          key={interview.number}
          id={interview.number === visitor ? 'demo-visitor-row' : undefined}
          onSelect={() => onOpen(interview.number)}
          title={`Interview ${interview.number} · ${interview.participant}`}
          markedBy={keptPassages(interview).length > 0 ? [researcher] : []}
          facts={[ENDING_WORDS[interview.ending]]}
        />
      ))}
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
      <Field label={IS.list.search} hint="Search by number, participant, reference, or words." className="mb-5 max-w-measure">
        <input type="search" value={query} onChange={(event) => demo.changeWorkspace('search', event.target.value)} />
      </Field>
      {matches.length > 0 ? (
        <DemoInterviewRegister label={IS.list.label} researcher={demo.script.researcher} visitor={demo.script.participant.number} interviews={matches} onOpen={demo.openInterview} />
      ) : <Empty>No interviews match.</Empty>}
      {!demo.kept ? <TakeInterviewInvite place="interviews" participant={demo.script.participant} onTake={demo.takeInterview} onSample={demo.loadSample} /> : null}
    </>
  );
}
