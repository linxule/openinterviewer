import { useRef, useState } from 'react';
import {
  Button,
  Choice,
  Coordinate,
  Facts,
  Field,
  Ground,
  GroundChoice,
  ModelEffortField,
  Outcome,
  Stage,
  studyGround,
  useFocusNext,
} from '@/components/ui';
import { LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  resolveSupportedEfforts,
} from '@/lib/providers/catalogTypes';
import { INTERVIEW_DEFAULT_EFFORT, REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { ConsentPage, Preview } from '@/components/protocol/ParticipantPages';
import { consentView, LANGUAGE_CHOICES, type DemoProtocol } from './study';
import type { DemoInterviewStage, DemoSession } from './useDemo';

// Component-memory-only: built statically from curated provider lists with zero network requests.
const DEMO_MODEL_GROUPS = buildModelGroupsWithCatalog(null);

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

  const { interview } = protocol.models;
  const savedInterview = savedProtocol.models.interview;
  const supportedEfforts = resolveSupportedEfforts(null, interview.provider, interview.name);
  const effortOptions = buildEffortOptions(supportedEfforts);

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
        <DirectTextBlocks
          list="guide"
          label="Interview questions"
          items={protocol.topicGuide}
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
        dirty={interviewerDirty}
        onOpen={() => demo.changeWorkspace('interviewStage', 'interviewer')}
        onClose={() => demo.changeWorkspace('interviewStage', null)}
        onContinue={() => advanceTo('consent')}
        headingRef={interviewerHeadingRef}
        summary={
          <Facts
            items={[
              <Coordinate key="model">{interview.name}</Coordinate>,
              `${REASONING_EFFORT_LABELS[interview.reasoning]} thinking`,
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
          <ModelEffortField
            idPrefix="demo-interviewer"
            modelLabel="Interviewer model"
            effortLabel="Thinking"
            provider={interview.provider}
            model={interview.name}
            effort={interview.reasoning}
            groups={DEMO_MODEL_GROUPS}
            efforts={effortOptions}
            defaultModelForProvider={(provider) => DEFAULT_MODEL_BY_PROVIDER[provider]}
            onModelChange={({ provider, model }) => {
              const nextSupported = resolveSupportedEfforts(null, provider, model);
              const nextEffort = coerceEffortForModel(interview.reasoning, nextSupported, INTERVIEW_DEFAULT_EFFORT);
              change({
                ...protocol,
                models: {
                  ...protocol.models,
                  interview: { provider, name: model, reasoning: nextEffort },
                },
              });
            }}
            onEffortChange={(effort) =>
              change({
                ...protocol,
                models: {
                  ...protocol.models,
                  interview: { ...interview, reasoning: effort },
                },
              })
            }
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
        <DirectTextBlocks
          list="consent"
          label="Consent clauses"
          items={consent.clauses}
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

function DirectTextBlocks({
  list,
  label,
  items,
  lang,
  onChange,
}: {
  list: 'guide' | 'consent';
  label: string;
  items: readonly string[];
  lang?: string;
  onChange: (index: number, text: string) => void;
}) {
  const consent = list === 'consent';

  return (
    <ol data-demo-blocks={list} aria-label={label} className="max-w-measure space-y-4">
      {items.map((text, index) => {
        const fieldLabel = consent
          ? `Consent clause ${index + 1}`
          : index === 0
            ? 'Opening question'
            : `Follow-up ${index}`;
        return (
          <li key={index} data-index={index}>
            <Field label={fieldLabel} htmlFor={`demo-${list}-${index}`} voice={consent ? 'words' : 'interface'}>
              <textarea
                rows={2}
                lang={lang}
                value={text}
                onChange={(event) => onChange(index, event.target.value)}
              />
            </Field>
          </li>
        );
      })}
    </ol>
  );
}
