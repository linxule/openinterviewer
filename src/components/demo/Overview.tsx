import { useRef, useState } from 'react';
import { Button, Ground, LinkLine, LinkMade, Section, VersionLine, useFocusNext } from '@/components/ui';
import { DemoInterviewRegister, MayaInvite } from './InterviewRegister';
import { DEMO_RESEARCHER } from './study';
import type { DemoSession } from './useDemo';

export function DemoOverview({ demo }: { demo: DemoSession }) {
  const { collecting, interviews, protocol, version } = demo.study;
  const complete = interviews.filter((interview) => interview.ending === 'concluded').length;
  const finished = interviews.length - complete;
  const [showCollectionOutcome, setShowCollectionOutcome] = useState(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  const focusOutcome = useFocusNext(() => outcome.current);

  return (
    <>
      <Ground tone="wash" className="max-w-[44rem] space-y-3 p-6 font-sans sm:p-8">
        <p className="max-w-[24ch] text-balance text-heading text-ink-900 sm:text-title">
          {`${interviews.length} interviews: ${complete} complete${finished > 0 ? `, ${finished} ended with Finish` : ''}.`}
        </p>
        <VersionLine version={version.number} by={DEMO_RESEARCHER} at={version.at} />
        <div className="flex flex-wrap items-baseline gap-x-5 pt-2">
          <Button type="button" variant="quiet" onClick={() => {
            focusOutcome(null);
            setShowCollectionOutcome(true);
            demo.toggleCollection();
          }}>
            {collecting ? 'Pause collection' : 'Resume collection'}
          </Button>
          {showCollectionOutcome ? (
            <p ref={outcome} tabIndex={-1} className="text-body text-ink-900">{collecting ? 'Collection resumed.' : 'Collection paused.'}</p>
          ) : null}
        </div>
      </Ground>
      <Section id="demo-research-question" title="Research question">
        <p className="max-w-measure text-prose text-ink-900">{protocol.researchQuestion}</p>
      </Section>
      <DemoParticipantLinks demo={demo} />
      <Section id="demo-kept-interviews" title="Kept interviews">
        <DemoInterviewRegister label="Kept interviews" interviews={interviews} onOpen={demo.openInterview} />
      </Section>
      {!demo.maya ? <MayaInvite place="overview" onTake={demo.takeMaya} onSample={demo.loadSample} /> : null}
    </>
  );
}

function DemoParticipantLinks({ demo }: { demo: DemoSession }) {
  const { added, showingLatest } = demo.study.links;
  const button = useRef<HTMLButtonElement>(null);
  const focusCreate = useFocusNext(() => button.current);

  return (
    <Section id="demo-participant-links" title="Participant links" actions={
      <Button ref={button} type="button" variant="text" onClick={demo.createLink}>Create participant link</Button>
    }>
      <ul>
        <LinkLine name="Reader panel" facts={['No expiry']} />
        {Array.from({ length: added }, (_, index) => (
          <LinkLine key={index} name={`Reader panel ${index + 2}`} facts={['No expiry']} />
        ))}
      </ul>
      {showingLatest ? (
        <div className="space-y-3">
          <LinkMade
            key={added}
            name={`Reader panel ${added + 1}`}
            url={`https://demo.example/p/reader-panel-${added + 1}`}
            onDismiss={() => {
              focusCreate(null);
              demo.dismissLink();
            }}
          />
          <Button type="button" variant="quiet" onClick={demo.openConsent}>Open as participant</Button>
        </div>
      ) : null}
    </Section>
  );
}
