import { Button, Page, PLACES, ResearcherScope, STUDY_STATE_WORDS, StudyFrame } from '@/components/ui';
import { DemoAnalysis } from './Analysis';
import { DemoAnalysisProtocolPlace } from './AnalysisProtocol';
import { DemoFiles } from './Files';
import { DemoInterviewDetail } from './Interview';
import { DemoInterviewList } from './InterviewRegister';
import { DemoOverview } from './Overview';
import { DemoProtocolPlace } from './Protocol';
import type { DemoSession } from './useDemo';

export function DemoResearcher({ demo }: { demo: DemoSession }) {
  const { script } = demo;
  const { place, number } = demo.researcher;
  const { interviews, protocol, collecting } = demo.study;
  const interview = place === 'interviews' ? interviews.find((entry) => entry.number === number) : undefined;
  const visitorReading = interview?.number === script.participant.number;
  const reading = interview?.reading;

  const actions = interview ? (
    <>
      <Button type="button" variant="text" onClick={() => demo.selectPlace('interviews')}>All interviews</Button>
      {reading ? (
        <Button type="button" variant="quiet" onClick={() => demo.openInterview(interview.number, reading.evidenceTurn)}>
          Trace in transcript
        </Button>
      ) : null}
      {visitorReading ? <Button type="button" variant="text" onClick={demo.replay}>Replay another path</Button> : null}
    </>
  ) : undefined;

  return (
    <ResearcherScope theme={demo.theme} className="min-h-full">
      <Page>
        <StudyFrame
          studyId={script.id}
          studyName={protocol.name}
          ground={protocol.ground}
          project={{ name: script.project }}
          place={place}
          onSelectPlace={demo.selectPlace}
          heading={interview ? `Interview ${interview.number}` : PLACES.find((item) => item.id === place)!.label}
          role="owner"
          state={collecting ? STUDY_STATE_WORDS.open : STUDY_STATE_WORDS.paused}
          actions={actions}
        >
          {place === 'overview' ? <DemoOverview demo={demo} /> : null}
          {place === 'interview-protocol' ? <DemoProtocolPlace demo={demo} /> : null}
          {place === 'interviews' ? (
            interview ? <DemoInterviewDetail key={interview.number} demo={demo} interview={interview} /> : <DemoInterviewList demo={demo} />
          ) : null}
          {place === 'analysis-protocol' ? <DemoAnalysisProtocolPlace demo={demo} /> : null}
          {place === 'analysis' ? <DemoAnalysis demo={demo} /> : null}
          {place === 'files' ? <DemoFiles demo={demo} /> : null}
        </StudyFrame>
      </Page>
    </ResearcherScope>
  );
}
