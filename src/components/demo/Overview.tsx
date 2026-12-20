import { useRef, useState } from 'react';
import { Button, Ground, LinkLine, LinkMade, Outcome, READING_WORDS, Section, VersionLine, useFocusNext } from '@/components/ui';
import { DemoInterviewRegister, TakeInterviewInvite } from './InterviewRegister';
import { awaitsReading } from './records';
import { S as SS } from '@/components/study/strings';
import type { DemoSession } from './useDemo';

export function DemoOverview({ demo }: { demo: DemoSession }) {
  const { script } = demo;
  const { collecting, interviews, protocol, version } = demo.study;
  const complete = interviews.filter((interview) => interview.ending === 'concluded').length;
  const finished = interviews.length - complete;
  const unread = interviews.filter(awaitsReading).length;
  const imported = interviews.some((interview) => interview.number === script.sampleImport.number);
  const [showCollectionOutcome, setShowCollectionOutcome] = useState(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  const focusOutcome = useFocusNext(() => outcome.current);

  return (
    <>
      <Ground tone="wash" className="max-w-[44rem] space-y-3 p-6 font-sans sm:p-8">
        <p className="max-w-[24ch] text-balance text-heading text-ink-900 sm:text-title">
          {`${interviews.length} interviews: ${complete} complete${finished > 0 ? `, ${finished} ended with Finish` : ''}.`}
          {unread > 0 ? ` ${READING_WORDS.none}: ${unread}.` : null}
        </p>
        <VersionLine version={version.number} by={script.researcher} at={version.at} />
        <div className="flex flex-wrap items-baseline gap-x-5 pt-2">
          <Button type="button" variant="quiet" onClick={() => {
            focusOutcome(null);
            setShowCollectionOutcome(true);
            demo.toggleCollection();
          }}>
            {collecting ? SS.collecting.pause : SS.collecting.resume}
          </Button>
          {showCollectionOutcome ? (
            <Outcome ref={outcome}>{collecting ? SS.collecting.resumed : SS.collecting.paused(0)}</Outcome>
          ) : null}
        </div>
      </Ground>
      <Section id="demo-research-question" title="Research question">
        <p className="max-w-measure text-prose text-ink-900">{protocol.researchQuestion}</p>
      </Section>
      <Section id="demo-shortcuts" title="Shortcuts">
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          <li><Button type="button" variant="text" onClick={() => demo.jumpToProtocolStage('guide')}>Interview guide</Button></li>
          <li><Button type="button" variant="text" onClick={() => demo.jumpToProtocolStage('interviewer')}>Interviewer model and thinking</Button></li>
          {imported ? null : <li><Button type="button" variant="text" onClick={() => demo.selectPlace('interviews')}>Import a sample transcript</Button></li>}
          <li><Button type="button" variant="text" onClick={() => demo.jumpToAnalysisStage('codebook')}>Codebook</Button></li>
          <li>
            <Button type="button" variant="text" onClick={() => {
              demo.changeWorkspace('analysisMode', 'ask');
              demo.selectPlace('analysis');
            }}>
              Ask about whole transcripts
            </Button>
          </li>
        </ul>
      </Section>
      <DemoParticipantLinks demo={demo} />
      <Section id="demo-kept-interviews" title={SS.latest.title}>
        <DemoInterviewRegister label={SS.latest.title} researcher={script.researcher} visitor={script.participant.number} interviews={interviews} onOpen={demo.openInterview} />
      </Section>
      {!demo.kept ? <TakeInterviewInvite place="overview" participant={script.participant} onTake={demo.takeInterview} onSample={demo.loadSample} /> : null}
    </>
  );
}

function DemoParticipantLinks({ demo }: { demo: DemoSession }) {
  const { added, showingLatest } = demo.study.links;
  const { name, slug } = demo.script.link;
  const button = useRef<HTMLButtonElement>(null);
  const focusCreate = useFocusNext(() => button.current);

  return (
    <Section id="demo-participant-links" title={SS.links.title} actions={
      <Button ref={button} type="button" variant="text" onClick={demo.createLink}>{SS.links.make}</Button>
    }>
      <ul>
        <LinkLine name={name} facts={['No expiry']} />
        {Array.from({ length: added }, (_, index) => (
          <LinkLine key={index} name={`${name} ${index + 2}`} facts={['No expiry']} />
        ))}
      </ul>
      {showingLatest ? (
        <div className="space-y-3">
          <LinkMade
            key={added}
            name={`${name} ${added + 1}`}
            url={`https://demo.example/p/${slug}-${added + 1}`}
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
