import { useRef, useState } from 'react';
import {
  Block, BlockList, Button, Choice, Code, Coordinate, Facts, Field, GroundChoice, PaperFrame,
  Section, Verbatim, studyGround, useFocusNext,
} from '@/components/ui';
import { LANGUAGE_ENGLISH_NAMES, LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { DemoConsent } from './Consent';
import { LANGUAGE_CHOICES, type DemoProtocol } from './study';
import type { DemoBlockList, DemoSession } from './useDemo';

export function DemoProtocolPlace({ demo }: { demo: DemoSession }) {
  const { protocol, version } = demo.study;
  const { protocolLanguage: language, editor, codeDraft } = demo.workspace;
  const [showSaved, setShowSaved] = useState(false);
  const scope = useRef<HTMLDivElement>(null);
  const focusNext = useFocusNext((selector: string) => scope.current?.querySelector<HTMLElement>(selector));
  const consent = protocol.consent[language];
  const languageName = LANGUAGE_ENGLISH_NAMES[language].split(' (')[0];

  function change(updated: DemoProtocol) {
    setShowSaved(false);
    demo.changeProtocol(updated);
  }

  function setBlock(list: DemoBlockList, index: number, open: boolean) {
    const row = `[data-demo-blocks="${list}"] [data-index="${index}"]`;
    focusNext(`${row} ${open ? 'textarea' : '[data-focus="open"]'}`);
    demo.changeWorkspace('editor', open ? { list, index } : null);
  }

  function save() {
    focusNext('#demo-version-outcome');
    setShowSaved(true);
    demo.saveVersion();
  }

  const { interview, readingAndComparison } = protocol.models;

  return (
    <div ref={scope}>
      <GroundChoice
        legend="Study color"
        value={studyGround(demo.script.id, protocol.ground)}
        onChange={(ground) => change({ ...protocol, ground })}
      />
      <Section id="demo-consent-editor" title="Consent page" aside={
        <PaperFrame label="What a participant reads" aside={languageName}>
          <DemoConsent protocol={protocol} language={language} />
        </PaperFrame>
      }>
        <Choice legend="Language" value={language} options={LANGUAGE_CHOICES} onChange={(value) => demo.changeWorkspace('protocolLanguage', value)} />
        <TextBlocks
          list="consent"
          label="Consent clauses"
          editor={editor}
          items={consent.clauses}
          onEdit={setBlock}
          lang={LANGUAGE_TAGS[language]}
          onChange={(index, value) => change({
            ...protocol,
            consent: {
              ...protocol.consent,
              [language]: {
                ...consent,
                clauses: consent.clauses.map((clause, position) => position === index ? value : clause),
              },
            },
          })}
        />
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <Button type="button" variant="primary" onClick={save}>Save version</Button>
          {showSaved ? <p tabIndex={-1} id="demo-version-outcome">Saved as version {version.number}.</p> : null}
        </div>
      </Section>
      <Section
        id="demo-guide"
        title="Interview guide"
        intro={`Edits change questions ${demo.script.participant.name} has not heard yet. The original follow-ups adapt to the path you choose.`}
      >
        <TextBlocks
          list="guide"
          label="Interview questions"
          editor={editor}
          items={protocol.topicGuide}
          onEdit={setBlock}
          onChange={(index, text) => change({
            ...protocol,
            topicGuide: protocol.topicGuide.map((question, position) => position === index ? text : question),
          })}
        />
        <h3 className="text-body font-bold text-ink-900">Interviewer instructions</h3>
        <p className="max-w-measure">{protocol.instructions}</p>
      </Section>
      <Section id="demo-thank-you-editor" title="Thank-you page">
        <div className="max-w-measure space-y-3">
          <p className="text-meta text-ink-500">Editing in {languageName}. Change the language under Consent page.</p>
          <Field label="Thank-you text" voice="words">
            <textarea
              lang={LANGUAGE_TAGS[language]}
              value={protocol.thankYou[language]}
              onChange={(event) => change({ ...protocol, thankYou: { ...protocol.thankYou, [language]: event.target.value } })}
            />
          </Field>
        </div>
      </Section>
      <Section id="demo-codebook" title="Codebook">
        <Codebook
          codes={protocol.codebook}
          value={codeDraft}
          onChange={(value) => demo.changeWorkspace('codeDraft', value)}
          onAdd={(code) => change({ ...protocol, codebook: [...protocol.codebook, code] })}
        />
      </Section>
      <Section id="demo-models" title="Models and speech">
        <ul className="space-y-2">
          <li><Facts items={['Interview', <Coordinate key="model">{interview.name}</Coordinate>, `${interview.reasoning} reasoning`]} /></li>
          <li><Facts items={['Reading and comparison', <Coordinate key="model">{readingAndComparison.name}</Coordinate>, `${readingAndComparison.reasoning} reasoning`]} /></li>
          <li><Facts items={['Voice', protocol.voice]} /></li>
        </ul>
      </Section>
    </div>
  );
}

function TextBlocks({ list, label, editor, items, lang, onEdit, onChange }: {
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
          const fieldLabel = consent ? `Consent clause ${index + 1}` : index === 0 ? 'Opening question' : `Follow-up ${index}`;
          const closedText = text || `Edit ${fieldLabel.toLowerCase()}`;
          return (
            <Block
              key={index}
              position={index + 1}
              count={items.length}
              open={open}
              onOpen={() => onEdit(list, index, true)}
              controls={<Button type="button" variant="text" onClick={() => onEdit(list, index, false)}>Done</Button>}
            >
              {open ? (
                <Field label={fieldLabel} voice={consent ? 'words' : 'interface'}>
                  <textarea rows={2} lang={lang} value={text} onChange={(event) => onChange(index, event.target.value)} />
                </Field>
              ) : consent ? (
                <Verbatim as="span" size="prose" className="whitespace-pre-wrap" lang={lang}>{closedText}</Verbatim>
              ) : <span className="whitespace-pre-wrap">{closedText}</span>}
            </Block>
          );
        })}
      </BlockList>
    </div>
  );
}

function Codebook({ codes, value, onChange, onAdd }: {
  codes: readonly string[];
  value: string;
  onChange: (value: string) => void;
  onAdd: (code: string) => void;
}) {
  const [outcome, setOutcome] = useState('');
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const focusOutcome = useFocusNext(() => outcomeRef.current);
  const code = value.trim();

  return (
    <>
      <ul className="space-y-2">
        {codes.map((label) => <li key={label}><Code label={label} /></li>)}
      </ul>
      <form className="max-w-measure space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!code) return;
        focusOutcome(null);
        if (codes.some((known) => known.toLowerCase() === code.toLowerCase())) {
          setOutcome('That code is already in the codebook.');
          return;
        }
        onAdd(code);
        onChange('');
        setOutcome(`Added “${code}” to the codebook.`);
      }}>
        <Field label="New code">
          <input value={value} onChange={(event) => { onChange(event.target.value); setOutcome(''); }} />
        </Field>
        <div className="flex flex-wrap items-baseline gap-x-5">
          <Button type="submit" variant="quiet" disabled={!code}>Add code</Button>
          {outcome ? <p ref={outcomeRef} tabIndex={-1}>{outcome}</p> : null}
        </div>
      </form>
    </>
  );
}
