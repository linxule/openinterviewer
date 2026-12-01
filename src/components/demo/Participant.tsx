import {
  Button, Choice, Coordinate, ENDING_WORDS, Facts, Ground, Page, PageHeading, ParticipantPage,
  Sheet, Transcript, Turn, Verbatim, studyGround,
} from '@/components/ui';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { DemoConsent } from './Consent';
import { DemoDisclosure } from './DemoDisclosure';
import { BRANCHES, mayaChoices, mayaTurns, QUESTION_COUNT } from './maya';
import { DEMO_STUDY_ID, LANGUAGE_CHOICES, THANK_YOU_HEADINGS } from './study';
import type { DemoSession } from './useDemo';

export function DemoParticipant({ demo }: { demo: DemoSession }) {
  const { maya, study: { protocol } } = demo;
  const { view, language } = demo.participant;
  const ground = studyGround(DEMO_STUDY_ID, protocol.ground);

  if (view === 'intro') {
    return (
      <Ground ground={ground} className="flex min-h-full flex-col">
        <Page className="w-full py-7 sm:py-10">
          <Verbatim size="cover" className="max-w-[18ch] text-balance">{protocol.name}</Verbatim>
        </Page>
        <Sheet className="flex-1 py-8 sm:py-12">
          <Page className="space-y-6">
            <PageHeading title="See an interview from both sides" />
            <p className="max-w-measure text-prose">
              Read the consent page, choose Maya’s answers, and get an interview reference.
              On the researcher side, open Overview, edit the Protocol, trace a reading in Interviews,
              compare accounts in Analysis, and preview the Files.
            </p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Button type="button" variant="primary" data-testid="demo-start" onClick={demo.openConsent}>
                Begin participant walkthrough
              </Button>
              <Button type="button" variant="quiet" data-testid="demo-open-researcher" onClick={() => demo.selectPlace('overview')}>
                Open researcher workspace
              </Button>
            </div>
            <DemoDisclosure />
          </Page>
        </Sheet>
      </Ground>
    );
  }

  return (
    <ParticipantPage ground={ground} className="min-h-full">
      <div className="space-y-8">
        <DemoDisclosure />
        {view === 'consent' ? (
          <>
            <div className="space-y-2">
              <Choice legend="Language" value={language} options={LANGUAGE_CHOICES} onChange={demo.setLanguage} />
              <p className="text-meta text-ink-500">The scripted conversation is in English.</p>
            </div>
            <DemoConsent protocol={protocol} language={language} onAccept={demo.startInterview} />
          </>
        ) : null}
        {view === 'interview' || view === 'complete' ? <MayaConversation demo={demo} /> : null}
        {view === 'deleted' ? (
          <>
            <PageHeading title="Answers deleted from this demo." />
            <Button type="button" variant="primary" onClick={demo.openConsent}>Start again</Button>
          </>
        ) : null}
        {view === 'thank-you' && maya ? (
          <>
            <div lang={LANGUAGE_TAGS[maya.language]} className="space-y-4">
              <h1 tabIndex={-1} className="text-title text-ink-900">{THANK_YOU_HEADINGS[maya.language]}</h1>
              <Verbatim size="prose" className="whitespace-pre-wrap">{protocol.thankYou[maya.language]}</Verbatim>
            </div>
            <p>
              <Facts items={['Interview reference', <Coordinate key="reference">{maya.reference}</Coordinate>, ENDING_WORDS[maya.ending]]} />
            </p>
            <Button
              type="button"
              variant="primary"
              data-testid="demo-thankyou-researcher"
              onClick={() => demo.openInterview(maya.number)}
            >
              Open Interview 4 on the researcher side
            </Button>
          </>
        ) : null}
      </div>
    </ParticipantPage>
  );
}

function MayaConversation({ demo }: { demo: DemoSession }) {
  const { maya } = demo;
  const { view, run } = demo.participant;
  const complete = view === 'complete';
  const turns = complete ? maya?.turns : run && mayaTurns(run);
  const path = complete ? maya?.path : run?.path;

  return (
    <div className="space-y-8">
      <h1 tabIndex={-1} className="text-place-heading text-ink-900">Scripted interview</h1>
      <div role="status" data-testid="demo-progress">
        <Facts items={[
          complete ? 'Interview complete' : `Question ${(run?.exchanges.length ?? 0) + 1} of ${QUESTION_COUNT}`,
          path && `Path: ${BRANCHES[path].label}`,
        ]} />
      </div>
      <div role="log" aria-label="Scripted interview transcript" aria-live="polite" aria-relevant="additions">
        <Transcript>
          {turns?.map((turn, index) => (
            <Turn
              key={index}
              speaker={turn.speaker}
              speakerLabel={turn.speaker === 'interviewer' ? 'Scripted interviewer' : 'Maya, fictional participant'}
              data-testid={turn.speaker === 'interviewer' ? 'demo-message-ai' : undefined}
            >
              {turn.text}
            </Turn>
          ))}
        </Transcript>
      </div>
      {complete && maya ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Button type="button" variant="primary" data-testid="demo-finish-complete" onClick={demo.showThankYou}>
            Continue to thank-you page
          </Button>
          <Button type="button" variant="quiet" data-testid="demo-view-insight" onClick={() => demo.openInterview(maya.number)}>
            See researcher reading
          </Button>
        </div>
      ) : run ? (
        <div className="space-y-4">
          <fieldset id="demo-answer-choices" tabIndex={-1} className="min-w-0 border-0 p-0">
            <legend className="text-heading text-ink-900">Choose Maya’s answer</legend>
            <div className="mt-2 flex flex-col items-start gap-y-2">
              {mayaChoices(run).map((choice) => (
                <Button
                  type="button"
                  variant="quiet"
                  key={choice.id}
                  data-testid={`demo-choice-${choice.id}`}
                  onClick={() => demo.chooseAnswer(choice)}
                  className="justify-start text-left"
                >
                  {choice.text}
                </Button>
              ))}
            </div>
          </fieldset>
          {run.exchanges.length > 0 ? (
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <Button type="button" variant="quiet" data-testid="demo-finish-early" onClick={demo.finishEarly}>
                Finish
              </Button>
              <Button type="button" variant="quiet" data-testid="demo-leave-delete" onClick={demo.deleteAnswers}>
                Leave and delete
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
