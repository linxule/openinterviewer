import { useRef, useState } from 'react';
import {
  Block,
  BlockList,
  Button,
  Choice,
  Coordinate,
  Facts,
  Field,
  Ground,
  GroundChoice,
  Outcome,
  Stage,
  Verbatim,
  studyGround,
  useFocusNext,
} from '@/components/ui';
import { LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { ConsentPage, Preview } from '@/components/protocol/ParticipantPages';
import { consentView, LANGUAGE_CHOICES, type DemoProtocol } from './study';
import type { DemoBlockList, DemoInterviewStage, DemoSession } from './useDemo';

export function DemoProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, version } = demo.study;
  const { protocolLanguage: language, interviewStage, editor } = demo.workspace;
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

  function setBlock(list: DemoBlockList, index: number, open: boolean) {
    const row = `[data-demo-blocks="${list}"] [data-index="${index}"]`;
    focusNext(`${row} ${open ? 'textarea' : '[data-focus="open"]'}`);
    demo.changeWorkspace('editor', open ? { list, index } : null);
  }

  function advanceTo(next: DemoInterviewStage) {
    focusStage(next);
    demo.changeWorkspace('interviewStage', next);
  }

  function save() {
    focusNext('#demo-version-outcome');
    setShowSaved(true);
    demo.saveVersion();
  }

  const { interview } = protocol.models;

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
        onOpen={() => demo.changeWorkspace('interviewStage', 'guide')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        onContinue={() => advanceTo('interviewer')}
        headingRef={guideHeadingRef}
        summary={`${protocol.topicGuide.length} questions · “${protocol.topicGuide[0]}”`}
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
        <TextBlocks
          list="guide"
          label="Interview questions"
          editor={editor}
          items={protocol.topicGuide}
          onEdit={setBlock}
          onChange={(index, text) =>
            change({
              ...protocol,
              topicGuide: protocol.topicGuide.map((question, position) => (position === index ? text : question)),
            })
          }
        />
      </Stage>

      <Stage
        id="demo-interviewer"
        step={2}
        title="Live AI interviewer"
        intro="How to ask, in your words, and the model conducting the conversation."
        open={interviewStage === 'interviewer'}
        onOpen={() => demo.changeWorkspace('interviewStage', 'interviewer')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        onContinue={() => advanceTo('consent')}
        headingRef={interviewerHeadingRef}
        summary={
          <Facts
            items={[
              <Coordinate key="model">{interview.name}</Coordinate>,
              `${interview.reasoning} reasoning`,
              `Voice ${protocol.voice.toLowerCase()}`,
            ]}
          />
        }
      >
        <div className="max-w-measure space-y-4">
          <Field label="Interviewer instructions">
            <textarea
              rows={3}
              value={protocol.instructions}
              onChange={(event) => change({ ...protocol, instructions: event.target.value })}
            />
          </Field>
          <ul className="space-y-2">
            <li>
              <Facts
                items={[
                  'Interviewer',
                  <Coordinate key="model">{interview.name}</Coordinate>,
                  `${interview.reasoning} reasoning`,
                ]}
              />
            </li>
            <li>
              <Facts items={['Voice', protocol.voice]} />
            </li>
          </ul>
        </div>
      </Stage>

      <Stage
        id="demo-consent-editor"
        step={3}
        title="Participant consent and ending"
        intro="What a participant reads before the interview starts and when it ends."
        open={interviewStage === 'consent'}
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
        <TextBlocks
          list="consent"
          label="Consent clauses"
          editor={editor}
          items={consent.clauses}
          onEdit={setBlock}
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

function TextBlocks({
  list,
  label,
  editor,
  items,
  lang,
  onEdit,
  onChange,
}: {
  list: DemoBlockList;
  label: string;
  editor: DemoSession['workspace']['editor'];
  items: readonly string[];
  lang?: string;
  onEdit: (list: DemoBlockList, index: number, open: boolean) => void;
  onChange: (index: number, text: string) => void;
}) {
  const consent = list === 'consent';

  return (
    <div data-demo-blocks={list} className="max-w-measure">
      <BlockList label={label}>
        {items.map((text, index) => {
          const open = editor?.list === list && editor.index === index;
          const fieldLabel = consent
            ? `Consent clause ${index + 1}`
            : index === 0
              ? 'Opening question'
              : `Follow-up ${index}`;
          const closedText = text || `Edit ${fieldLabel.toLowerCase()}`;
          return (
            <Block
              key={index}
              position={index + 1}
              count={items.length}
              open={open}
              onOpen={() => onEdit(list, index, true)}
              controls={
                <Button type="button" variant="text" onClick={() => onEdit(list, index, false)}>
                  Done
                </Button>
              }
            >
              {open ? (
                <Field label={fieldLabel} voice={consent ? 'words' : 'interface'}>
                  <textarea
                    rows={2}
                    lang={lang}
                    value={text}
                    onChange={(event) => onChange(index, event.target.value)}
                  />
                </Field>
              ) : consent ? (
                <Verbatim as="span" size="prose" className="whitespace-pre-wrap" lang={lang}>
                  {closedText}
                </Verbatim>
              ) : (
                <span className="whitespace-pre-wrap">{closedText}</span>
              )}
            </Block>
          );
        })}
      </BlockList>
    </div>
  );
}
