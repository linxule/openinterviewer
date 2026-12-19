import { useState } from 'react';
import {
  Button, Choice, Coordinate, ENDING_WORDS, Facts, Field, Ground, Label, Page, PageHeading, ParticipantPage,
  Sheet, Shelf, StudyRow, Transcript, Turn, Verbatim, studyGround,
} from '@/components/ui';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { ConsentPage } from '@/components/protocol/ParticipantPages';
import { DemoKept } from './Kept';
import { runChoices, runTurns } from './run';
import { QUESTION_COUNT } from './script';
import { DEMO_SCRIPTS } from './scripts';
import { consentView, LANGUAGE_CHOICES, THANK_YOU_HEADINGS } from './study';
import type { DemoSession } from './useDemo';

export function DemoParticipant({ demo }: { demo: DemoSession }) {
  if (demo.participant.view === 'choose') return <DemoChooser demo={demo} />;
  // Both sides at once: the participant's page, and beside it (under it on a narrow screen) what the researcher keeps.
  return (
    <div className="lg:grid lg:h-full lg:grid-cols-2 lg:gap-x-1.5">
      {/* Each side scrolls on its own; `relative` keeps what a screen reader alone hears (sr-only, absolute) inside its side, not overflowing the page. */}
      <div className="lg:relative lg:min-h-0 lg:overflow-y-auto">
        <ParticipantSide demo={demo} />
      </div>
      <DemoKept demo={demo} />
    </div>
  );
}

function DemoChooser({ demo }: { demo: DemoSession }) {
  return (
    <Sheet className="min-h-full py-8 sm:py-12">
      <Page className="space-y-8">
        <div className="space-y-4">
          <PageHeading title="See an interview from both sides" />
          <p className="max-w-measure text-prose">
            Pick a study and answer its interview as the participant. Beside the conversation you see what the researcher
            keeps: each turn as it is saved, then the reading that cites it.
          </p>
        </div>
        <Shelf label="Studies in this demo" className="max-w-4xl">
          {DEMO_SCRIPTS.map((script) => (
            <StudyRow
              key={script.id}
              name={script.protocol.name}
              ground={studyGround(script.id, script.protocol.ground)}
              facts={[`You answer as ${script.participant.name}`, `${script.interviews.length} interviews kept`]}
              onSelect={() => demo.chooseStudy(script)}
            />
          ))}
        </Shelf>
        <p className="max-w-measure">
          Both studies, their participants and their records are fictional. No model runs here: the questions, readings
          and analysis were written in advance. Nothing you choose or type leaves this tab, and a refresh clears it.
        </p>
      </Page>
    </Sheet>
  );
}

function ParticipantSide({ demo }: { demo: DemoSession }) {
  const { kept, script, study: { protocol } } = demo;
  const { view, language } = demo.participant;
  const ground = studyGround(script.id, protocol.ground);

  return (
    <ParticipantPage ground={ground} name={protocol.name} quote={view === 'thank-you' ? 'close' : 'open'} className="min-h-full">
      <div className="space-y-8">
        {view === 'consent' ? (
          <>
            <div className="space-y-2">
              <Choice legend="Language" value={language} options={LANGUAGE_CHOICES} onChange={demo.setLanguage} />
              <p className="text-meta text-ink-500">The scripted conversation is in English.</p>
            </div>
            <ConsentPage page={consentView(protocol, language)} heading="h1" onAccept={demo.startInterview} />
          </>
        ) : null}
        {view === 'interview' || view === 'complete' ? <Conversation demo={demo} /> : null}
        {view === 'deleted' ? (
          <>
            <PageHeading title="Answers deleted from this demo." />
            <Button type="button" variant="primary" onClick={demo.openConsent}>Start again</Button>
          </>
        ) : null}
        {view === 'thank-you' && kept ? (
          <>
            <div lang={LANGUAGE_TAGS[kept.language]} className="space-y-4">
              <h1 tabIndex={-1} className="text-title text-ink-900">{THANK_YOU_HEADINGS[kept.language]}</h1>
              <Verbatim size="prose" className="whitespace-pre-wrap">{protocol.thankYou[kept.language]}</Verbatim>
            </div>
            <p>
              <Facts items={['Interview reference', <Coordinate key="reference">{kept.reference}</Coordinate>, ENDING_WORDS[kept.ending]]} />
            </p>
          </>
        ) : null}
      </div>
    </ParticipantPage>
  );
}

function Conversation({ demo }: { demo: DemoSession }) {
  const { kept, script } = demo;
  const { view, run } = demo.participant;
  const name = script.participant.name;
  const complete = view === 'complete';
  const turns = complete ? kept?.turns : run && runTurns(run);
  const path = complete ? kept?.path : run?.path;

  return (
    <div className="space-y-8">
      <h1 tabIndex={-1} className="text-place-heading text-ink-900">Scripted interview</h1>
      <div role="status" data-testid="demo-progress">
        <Facts items={[
          complete ? 'Interview complete' : `Question ${(run?.exchanges.length ?? 0) + 1} of ${QUESTION_COUNT}`,
          path && `Path: ${script.branches[path].label}`,
        ]} />
      </div>
      <div role="log" aria-label="Scripted interview transcript" aria-live="polite" aria-relevant="additions">
        <Transcript>
          {turns?.map((turn, index) => (
            <Turn
              key={index}
              speaker={turn.speaker}
              speakerLabel={turn.speaker === 'interviewer' ? 'Scripted interviewer' : `${name}, fictional participant`}
              data-testid={turn.speaker === 'interviewer' ? 'demo-message-ai' : undefined}
            >
              {turn.text}
            </Turn>
          ))}
        </Transcript>
      </div>
      {complete && kept ? (
        <Button type="button" variant="primary" data-testid="demo-finish-complete" onClick={demo.showThankYou}>
          Continue to thank-you page
        </Button>
      ) : run ? (
        <div className="space-y-8">
          <Ground tone="wash" bleed className="py-6">
            <fieldset id="demo-answer-choices" tabIndex={-1} className="min-w-0 border-0 p-0">
              <legend><Label>Choose {name}’s answer</Label></legend>
              <div className="mt-3 flex flex-col gap-y-2.5">
                {runChoices(script, run).map((choice) => (
                  <button
                    type="button"
                    key={choice.id}
                    data-testid={`demo-choice-${choice.id}`}
                    onClick={() => demo.chooseAnswer(choice)}
                    className="min-h-11 w-full border-b-2 border-ink-400 bg-paper-1 px-4 py-3 text-left transition-colors hover:border-ink-900"
                  >
                    <Verbatim as="span" size="prose" className="text-ink-900">{choice.text}</Verbatim>
                  </button>
                ))}
              </div>
            </fieldset>
            {run.exchanges.length === QUESTION_COUNT - 1 ? <OwnWords key={run.next.text} name={name} onAnswer={demo.answerInOwnWords} /> : null}
          </Ground>
          {run.exchanges.length > 0 ? (
            <div className="flex flex-wrap items-start justify-between gap-3">
              <Button type="button" variant="quiet" data-testid="demo-finish-early" onClick={demo.finishEarly}>
                Finish
              </Button>
              <Button type="button" variant="text" data-testid="demo-leave-delete" onClick={demo.deleteAnswers}>
                Leave and delete
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The last answer, in the visitor's own words: kept exactly as written. */
function OwnWords({ name, onAnswer }: { name: string; onAnswer: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <form
      className="mt-8 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) onAnswer(text);
      }}
    >
      <Field label="Or answer in your own words" hint={`This is kept as ${name}’s answer, word for word.`} voice="words" opens>
        <textarea data-testid="demo-own-words" value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <Button type="submit" variant="quiet" disabled={!text.trim()} data-testid="demo-send-own-words">Send this answer</Button>
    </form>
  );
}
