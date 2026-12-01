import { Button, Page, PLACES, ResearcherScope, STUDY_STATE_WORDS, StudyFrame } from '@/components/ui';
import { DemoAnalysis } from './Analysis';
import { DemoDisclosure } from './DemoDisclosure';
import { DemoFiles } from './Files';
import { DemoInterviewDetail } from './Interview';
import { DemoInterviewList } from './InterviewRegister';
import { MAYA_NUMBER } from './maya';
import { DemoOverview } from './Overview';
import { DemoProtocolPlace } from './Protocol';
import { DEMO_PROJECT, DEMO_STUDY_ID } from './study';
import type { DemoSession } from './useDemo';

export function DemoResearcher({ demo }: { demo: DemoSession }) {
  const { place, number } = demo.researcher;
  const { interviews, protocol, collecting } = demo.study;
  const interview = place === 'interviews' ? interviews.find((entry) => entry.number === number) : undefined;
  const mayaReading = interview?.number === MAYA_NUMBER;
  const reading = interview?.reading;

  const actions = interview ? (
    <>
      <Button type="button" variant="text" onClick={() => demo.selectPlace('interviews')}>All interviews</Button>
      {reading ? (
        <Button type="button" variant="quiet" onClick={() => demo.openInterview(interview.number, reading.evidenceTurn)}>
          Trace in transcript
        </Button>
      ) : null}
      {mayaReading ? <Button type="button" variant="text" onClick={demo.replay}>Replay another path</Button> : null}
    </>
  ) : undefined;

  return (
    <ResearcherScope theme={demo.theme} className="min-h-full">
      <Page>
        <StudyFrame
          studyId={DEMO_STUDY_ID}
          studyName={protocol.name}
          ground={protocol.ground}
          project={{ name: DEMO_PROJECT }}
          place={place}
          onSelectPlace={demo.selectPlace}
          heading={interview ? `Interview ${interview.number}` : PLACES.find((item) => item.id === place)!.label}
          role="owner"
          state={collecting ? STUDY_STATE_WORDS.open : STUDY_STATE_WORDS.paused}
          actions={actions}
        >
          <div className="mb-8">
            <DemoDisclosure mayaReading={mayaReading} />
          </div>
          {place === 'overview' ? <DemoOverview demo={demo} /> : null}
          {place === 'protocol' ? <DemoProtocolPlace demo={demo} /> : null}
          {place === 'interviews' ? (
            interview ? <DemoInterviewDetail key={interview.number} demo={demo} interview={interview} /> : <DemoInterviewList demo={demo} />
          ) : null}
          {place === 'analysis' ? <DemoAnalysis demo={demo} /> : null}
          {place === 'files' ? <DemoFiles demo={demo} /> : null}
        </StudyFrame>
      </Page>
    </ResearcherScope>
  );
}
