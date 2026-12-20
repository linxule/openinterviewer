import { useRef, useState } from 'react';
import {
  Button,
  Choice,
  Facts,
  Field,
  Ground,
  GroundChoice,
  Outcome,
  Stage,
  studyGround,
  useFocusNext,
} from '@/components/ui';
import { LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { INTERVIEW_DEFAULT_EFFORT } from '@/lib/providers/effort';
import { ConsentPage, Preview } from '@/components/protocol/ParticipantPages';
import { EditableList } from './EditableList';
import { DemoModelField, ModelShortcuts } from './ModelField';
import { QUESTION_COUNT } from './script';
import { consentView, LANGUAGE_CHOICES, type DemoProtocol } from './study';
import type { DemoInterviewStage, DemoSession } from './useDemo';

function guideLabel(index: number): string {
  return index === 0 ? 'Opening question' : `Follow-up ${index}`;
}

export function DemoProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, savedProtocol, version } = demo.study;
  const { protocolLanguage: language, interviewStage } = demo.workspace;
  const [showSaved, setShowSaved] = useState(false);
  const scope = useRef<HTMLDivElement>(null);
  const guideHeadingRef = useRef<HTMLHeadingElement>(null);
  const interviewerHeadingRef = useRef<HTMLHeadingElement>(null);
  const consentHeadingRef = useRef<HTMLHeadingElement>(null);

  const focusNext = useFocusNext((selector: string) => scope.current?.querySelector<HTMLElement>(selector));
  const focusStage = useFocusNext((to: DemoInterviewStage) => {
    if (to === 'guide') return guideHeadingRef.current;
    if (to === 'interviewer') return interviewerHeadingRef.current;
    return consentHeadingRef.current;
  });
  const consent = protocol.consent[language];

  function change(updated: DemoProtocol) {
    setShowSaved(false);
    demo.changeProtocol(updated);
  }

  function advanceTo(next: DemoInterviewStage) {
    focusStage(next);
    demo.changeWorkspace('interviewStage', next);
  }

  function save() {
    focusNext('#demo-version-outcome');
    setShowSaved(true);
    demo.saveVersion('interview-protocol');
  }

  function openInterviewerAt(control: 'model' | 'effort') {
    focusNext(`#demo-interviewer-${control}`);
    demo.changeWorkspace('interviewStage', 'interviewer');
  }

  const { interview } = protocol.models;
  const savedInterview = savedProtocol.models.interview;
  const guideLength = protocol.topicGuide.length;

  const guideDirty =
    protocol.topicGuide.length !== savedProtocol.topicGuide.length
    || protocol.topicGuide.some((question, index) => question !== savedProtocol.topicGuide[index]);
  const interviewerDirty =
    protocol.instructions !== savedProtocol.instructions
    || interview.provider !== savedInterview.provider
    || interview.name !== savedInterview.name
    || interview.reasoning !== savedInterview.reasoning;
  const consentDirty =
    JSON.stringify(protocol.consent) !== JSON.stringify(savedProtocol.consent)
    || JSON.stringify(protocol.thankYou) !== JSON.stringify(savedProtocol.thankYou);

  return (
    <div ref={scope} className="font-sans">
      <div className="mb-8 space-y-4">
        <p className="max-w-measure text-meta text-ink-500">
          Research question: <span className="text-ink-900">{protocol.researchQuestion}</span>
        </p>
        <GroundChoice
          legend="Color"
          value={studyGround(demo.script.id, protocol.ground)}
          onChange={(ground) => change({ ...protocol, ground })}
        />
      </div>

      <Stage
        id="demo-guide"
        step={1}
        title="Interview guide"
        intro={`Edits change questions ${demo.script.participant.name} has not heard yet. The original follow-ups adapt to the path you choose.`}
        open={interviewStage === 'guide'}
        dirty={guideDirty}
        onOpen={() => demo.changeWorkspace('interviewStage', 'guide')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        onContinue={() => advanceTo('interviewer')}
        headingRef={guideHeadingRef}
        summary={guideLength === 0 ? 'No questions yet.' : `${guideLength} ${guideLength === 1 ? 'question' : 'questions'} · “${protocol.topicGuide[0]}”`}
        aside={
          <Ground tone="wash" className="space-y-3 p-6">
            <p className="text-meta font-bold text-ink-900">Protocol preview</p>
            <p className="text-meta text-ink-500">{protocol.researchQuestion}</p>
            <ol className="list-decimal space-y-1.5 pl-5 text-meta text-ink-900">
              {protocol.topicGuide.map((question, index) => (
                <li key={index}>{question}</li>
              ))}
            </ol>
          </Ground>
        }
      >
        <EditableList
          label="Interview questions"
          items={protocol.topicGuide}
          name={(_, index) => guideLabel(index)}
          addLabel="+ Add question"
          onChange={(topicGuide) => change({ ...protocol, topicGuide })}
          renderItem={(index) => (
            <Field label={guideLabel(index)} htmlFor={`demo-guide-${index}`} className="w-full">
              <textarea
                rows={2}
                value={protocol.topicGuide[index]}
                onChange={(event) => change({
                  ...protocol,
                  topicGuide: protocol.topicGuide.map((question, position) => (position === index ? event.target.value : question)),
                })}
              />
            </Field>
          )}
        />
        {guideLength !== QUESTION_COUNT ? (
          <p className="max-w-measure text-meta text-ink-500">
            {guideLength > QUESTION_COUNT
              ? `This scripted interview asks only the first ${QUESTION_COUNT} questions.`
              : `This scripted interview always asks ${QUESTION_COUNT} questions; where the guide has fewer, it asks the script’s own.`}
          </p>
        ) : null}
      </Stage>

      <Stage
        id="demo-interviewer"
        step={2}
        title="Live AI interviewer"
        intro="How to ask, in your words, and the model conducting the conversation."
        open={interviewStage === 'interviewer'}
        dirty={interviewerDirty}
        onOpen={() => demo.changeWorkspace('interviewStage', 'interviewer')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        onContinue={() => advanceTo('consent')}
        headingRef={interviewerHeadingRef}
        summary={
          <Facts
            items={[
              <ModelShortcuts key="model" task="interviewer" setting={interview} onOpen={openInterviewerAt} />,
              `Voice ${protocol.voice.toLowerCase()}`,
            ]}
          />
        }
      >
        <div className="max-w-measure space-y-5">
          <Field label="Interviewer instructions">
            <textarea
              rows={3}
              value={protocol.instructions}
              onChange={(event) => change({ ...protocol, instructions: event.target.value })}
            />
          </Field>
          <DemoModelField
            idPrefix="demo-interviewer"
            modelLabel="Interviewer model"
            setting={interview}
            fallbackEffort={INTERVIEW_DEFAULT_EFFORT}
            onChange={(setting) => change({ ...protocol, models: { ...protocol.models, interview: setting } })}
          />
          <p>
            <Facts items={['Voice', protocol.voice]} />
          </p>
        </div>
      </Stage>

      <Stage
        id="demo-consent-editor"
        step={3}
        title="Participant consent and ending"
        intro="What a participant reads before the interview starts and when it ends."
        open={interviewStage === 'consent'}
        dirty={consentDirty}
        onOpen={() => demo.changeWorkspace('interviewStage', 'consent')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        headingRef={consentHeadingRef}
        summary={`${consent.clauses.length} clauses in ${languageName(language)} · “${consent.clauses[0]}”`}
        aside={
          <Preview title="What a participant reads" language={language}>
            <ConsentPage page={consentView(protocol, language)} heading="h2" />
          </Preview>
        }
      >
        <Choice
          legend="Language"
          value={language}
          options={LANGUAGE_CHOICES}
          onChange={(value) => demo.changeWorkspace('protocolLanguage', value)}
        />
        <ConsentClauses
          clauses={consent.clauses}
          lang={LANGUAGE_TAGS[language]}
          onChange={(index, value) =>
            change({
              ...protocol,
              consent: {
                ...protocol.consent,
                [language]: {
                  ...consent,
                  clauses: consent.clauses.map((clause, position) => (position === index ? value : clause)),
                },
              },
            })
          }
        />
        <div className="max-w-measure space-y-3 pt-2">
          <p className="text-meta text-ink-500">
            Editing thank-you page in {languageName(language)}.
          </p>
          <Field label="Thank-you text" voice="words">
            <textarea
              lang={LANGUAGE_TAGS[language]}
              value={protocol.thankYou[language]}
              onChange={(event) =>
                change({ ...protocol, thankYou: { ...protocol.thankYou, [language]: event.target.value } })
              }
            />
          </Field>
        </div>
      </Stage>

      <div className="mt-10 flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <Button type="button" variant="primary" onClick={save}>
          Save
        </Button>
        {showSaved ? (
          <Outcome id="demo-version-outcome">
            {`Saved as version ${version.number}. Anyone opening the participant link now will see this version.`}
          </Outcome>
        ) : null}
      </div>
    </div>
  );
}

/** A consent page's clauses, edited in place; each language holds the same clauses, so their number is fixed here. */
function ConsentClauses({ clauses, lang, onChange }: {
  clauses: readonly string[];
  lang: string;
  onChange: (index: number, text: string) => void;
}) {
  return (
    <ol aria-label="Consent clauses" className="max-w-measure space-y-4">
      {clauses.map((text, index) => (
        <li key={index}>
          <Field label={`Consent clause ${index + 1}`} htmlFor={`demo-consent-${index}`} voice="words">
            <textarea rows={2} lang={lang} value={text} onChange={(event) => onChange(index, event.target.value)} />
          </Field>
        </li>
      ))}
    </ol>
  );
}
