'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Choice, ChoiceList, Facts, Gap, GroundChoice, Label, Section, Verbatim, useAnnounce, useFocusNext, type SectionFold } from '@/components/ui';
import { INTERVIEW_LANGUAGES, type InterviewLanguage, LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
import { studyGround } from '@/lib/protocol/ground';
import { splitConsent, splitGuide } from '@/lib/protocol/paste';
import {
  aboutObservedStimulus,
  inLanguages,
  INTERVIEWER_VOICE_SENTENCES,
  STARTING_CONSENT_BLOCKS,
  STARTING_INSTRUCTIONS,
  VOICE_SENTENCES,
  type StartingText,
} from '@/lib/protocol/startingTexts';
import { GUIDE_PROMPT_KINDS, type Code, type GuideItem, type LocalizedText, type Protocol } from '@/lib/protocol/types';
import { REASONING_EFFORTS } from '@/lib/providers/effort';
import { INTERVIEWER_VOICE_MODES, VOICE_INPUT_MODES } from '@/types';
import { BlockList } from './BlockList';
import { AddMenu, LanguageSwitch, PasteTarget, Select, TextArea, TextField } from './controls';
import type { SentenceOffer } from './draftStore';
import { modelName, Models, oneModel } from './Models';
import { ConsentPage, Preview, ThankYouPage } from './ParticipantPages';
import type { ConsentRow } from './ProtocolDocument';
import { optionWords, S } from './strings';

export type Change = (update: (draft: Protocol) => Protocol) => void;

export interface ListFocus {
  active: number | null;
  onActive: (index: number | null) => void;
}

interface Common {
  draft: Protocol;
  change: Change;
  canEdit: boolean;
  list: (name: string) => ListFocus;
}

const muted = 'font-sans text-body text-ink-500';
const body = 'font-sans text-body text-ink-900';

const withText = (text: LocalizedText, language: InterviewLanguage, words: string): LocalizedText => ({ ...text, [language]: words });

/** An id for a new guide item or code that no item in the list has. */
export function freeId(prefix: string, taken: readonly { id: string }[]): string {
  const ids = new Set(taken.map((item) => item.id));
  let n = taken.length + 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

/** The participant's page, beside the words on wide screens; behind a button on narrow ones, so the words come first. */
function PreviewToggle({ title, language, children }: { title: string; language: InterviewLanguage; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Button variant="text" aria-expanded={shown} onClick={() => setShown(!shown)} className="lg:hidden">
        {shown ? S.consent.hidePreview : S.consent.showPreview}
      </Button>
      <div className={shown ? 'mt-3 lg:mt-0' : 'hidden lg:block'}>
        <Preview title={title} language={language}>{children}</Preview>
      </div>
    </>
  );
}

/** The study's name, which a participant reads as the consent page's heading. A reader sees it in the study's frame. */
export function NameField({ draft, change, canEdit }: Common) {
  if (!canEdit) return null;
  return (
    <div className="max-w-[44rem]">
      <TextField
        id="protocol-name"
        label={S.about.name}
        voice="words"
        value={draft.name}
        onChange={(name) => change((d) => ({ ...d, name }))}
      />
    </div>
  );
}

/**
 * The study's colour: its frame's ground and the ground of the participant's
 * pages. It shows the colour the study stands on now (the one it was handed
 * if it never chose); a change is saved as a new version, like a new name.
 */
export function ColourField({ draft, change, canEdit, studyId }: Common & { studyId: string }) {
  if (!canEdit) return null;
  return (
    <div className="max-w-[44rem]">
      <GroundChoice
        legend={S.about.color}
        value={studyGround(studyId, draft.ground)}
        onChange={(ground) => change((d) => ({ ...d, ground }))}
      />
    </div>
  );
}

/** One short participant-facing consent text (page label or accept button): reads as a document row at rest, opens in place on click or "Show me". */
function ConsentTextRow({ id, label, language, text, open, onOpen, onClose, onChange }: {
  id: ConsentRow;
  label: string;
  language: InterviewLanguage;
  text: LocalizedText;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChange: (words: string) => void;
}) {
  const tag = LANGUAGE_TAGS[language];
  const shown = textIn(text, language);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusTrigger = useFocusNext((_to: 'trigger') => triggerRef.current);
  const wasOpen = useRef(false);

  useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      document.getElementById(id)?.focus();
    }
    wasOpen.current = open;
  }, [open, id]);

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={false}
        onClick={onOpen}
        className="-mx-3 block w-[calc(100%+1.5rem)] space-y-1 px-3 py-2 text-left transition-colors hover:bg-paper-2 focus-visible:outline-offset-[-3px]"
      >
        <Label className="block">{label}</Label>
        {shown === null
          ? <Gap lang="en">{S.consent.noText(language)}</Gap>
          : <Verbatim as="span" lang={tag} size="prose" className="block text-ink-900">{shown}</Verbatim>}
      </button>
    );
  }

  return (
    <div role="group" aria-label={label} className="my-2 border-l-[6px] border-ink-900 py-3 pl-3">
      <div className="space-y-2">
        <TextField
          id={id}
          label={label}
          voice="words"
          lang={tag}
          value={text[language] ?? ''}
          onChange={onChange}
        />
        <div className="flex justify-end">
          <Button variant="text" onClick={() => { focusTrigger('trigger'); onClose(); }}>{S.actions.done}</Button>
        </div>
      </div>
    </div>
  );
}

export function ConsentSection({ draft, change, canEdit, list, language, setLanguage, activeRow, onActiveRow }: Common & {
  language: InterviewLanguage;
  setLanguage: (language: InterviewLanguage) => void;
  activeRow: ConsentRow | null;
  onActiveRow: (row: ConsentRow | null) => void;
}) {
  const announce = useAnnounce();
  const { consent } = draft;
  const focus = list('consent');
  const tag = LANGUAGE_TAGS[language];

  const addBlock = (text: LocalizedText) => {
    change((d) => ({ ...d, consent: { ...d.consent, blocks: [...d.consent.blocks, { text }] } }));
    focus.onActive(consent.blocks.length);
  };

  const toGuide = (index: number) => {
    const block = consent.blocks[index];
    const words = textIn(block.text, language) ?? draft.languages.map((l) => textIn(block.text, l)).find(Boolean) ?? '';
    change((d) => ({
      ...d,
      consent: { ...d.consent, blocks: d.consent.blocks.filter((_, i) => i !== index) },
      guide: [...d.guide, { id: freeId('question', d.guide), kind: 'question', text: words, probes: [] }],
    }));
    announce(`Moved to the guide as item ${draft.guide.length + 1}.`);
  };

  const preview = (
    <PreviewToggle title={S.consent.preview} language={language}>
      <ConsentPage page={renderConsentPage(draft, language)} heading="h2" />
    </PreviewToggle>
  );

  return (
    <Section id="consent" title={S.consent.title} intro={S.consent.intro} aside={preview}>
      <LanguageSwitch languages={draft.languages} value={language} onChange={setLanguage} />
      {canEdit ? (
        <div className="space-y-1">
          <ConsentTextRow
            id="consent-label"
            label={S.consent.label}
            language={language}
            text={consent.label}
            open={activeRow === 'consent-label'}
            onOpen={() => onActiveRow('consent-label')}
            onClose={() => onActiveRow(null)}
            onChange={(words) => change((d) => ({ ...d, consent: { ...d.consent, label: withText(d.consent.label, language, words) } }))}
          />
          <ConsentTextRow
            id="consent-accept"
            label={S.consent.accept}
            language={language}
            text={consent.acceptLabel}
            open={activeRow === 'consent-accept'}
            onOpen={() => onActiveRow('consent-accept')}
            onClose={() => onActiveRow(null)}
            onChange={(words) => change((d) => ({ ...d, consent: { ...d.consent, acceptLabel: withText(d.consent.acceptLabel, language, words) } }))}
          />
        </div>
      ) : null}
      <BlockList
        name="consent"
        label={S.consent.title}
        items={consent.blocks}
        onChange={(blocks) => change((d) => ({ ...d, consent: { ...d.consent, blocks } }))}
        canEdit={canEdit}
        {...focus}
        describe={(_block, index) => S.consent.block(index)}
        renderView={(block) => {
          const words = textIn(block.text, language);
          return words === null
            ? <Gap lang="en">{S.consent.noText(language)}</Gap>
            : <Verbatim lang={tag} size="prose" className="whitespace-pre-wrap text-ink-900">{words}</Verbatim>;
        }}
        renderEditor={({ item, update }) => (
          <TextArea
            label={`${S.consent.blockField} (${languageName(language)})`}
            lang={tag}
            voice="words"
            rows={3}
            value={item.text[language] ?? ''}
            onChange={(words) => update({ ...item, text: withText(item.text, language, words) })}
          />
        )}
        transfer={{ label: S.consent.toGuide, onTransfer: toGuide }}
      />
      {canEdit ? (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-1">
          <AddMenu
            label={S.consent.add}
            options={[
              { label: S.consent.ownText, onSelect: () => addBlock({}) },
              ...Object.values(STARTING_CONSENT_BLOCKS).map((start) => ({
                label: start.title,
                onSelect: () => addBlock(inLanguages(start.text, draft.languages)),
              })),
            ]}
          />
          <div>
            <PasteTarget
              label={S.paste.consent}
              hint={S.paste.consentHint(language)}
              voice="words"
              lang={tag}
              split={splitConsent}
              onAdd={(pieces) => {
                change((d) => ({ ...d, consent: { ...d.consent, blocks: [...d.consent.blocks, ...pieces.map((words) => ({ text: { [language]: words } }))] } }));
                announce(S.paste.addedConsent(pieces.length));
              }}
            />
          </div>
        </div>
      ) : null}
    </Section>
  );
}

function GuideItemView({ item }: { item: GuideItem }) {
  const probes = item.kind === 'profile' ? [] : item.probes.filter((probe) => probe.trim() !== '');
  return (
    <span className="block space-y-0.5">
      <Label className="block">{S.guide.kind[item.kind]}</Label>
      <span className={`block ${body}`}>{item.kind === 'profile' ? item.field.label : item.text}</span>
      {item.kind === 'profile' && item.field.extractionHint ? <span className={`block ${muted}`}>{item.field.extractionHint}</span> : null}
      {probes.length > 0 ? <span className={`block ${muted}`}>{S.guide.probes}: {probes.join(' · ')}</span> : null}
    </span>
  );
}

function GuideItemEditor({ item, update }: { item: GuideItem; update: (next: GuideItem) => void }) {
  if (item.kind === 'profile') {
    const field = item.field;
    const set = (next: Partial<typeof field>) => update({ ...item, field: { ...field, ...next } });
    return (
      <div className="space-y-3">
        <TextField label={S.guide.profileLabel} value={field.label} onChange={(label) => set({ label })} />
        <TextArea label={S.guide.profileHint} value={field.extractionHint} onChange={(extractionHint) => set({ extractionHint })} />
        <label className={`flex min-h-11 items-center gap-2 md:min-h-9 ${body}`}>
          <input type="checkbox" checked={field.required} onChange={(event) => set({ required: event.target.checked })} className="size-4 accent-action" />
          {S.guide.profileRequired}
        </label>
        <TextArea
          label={S.guide.profileOptions}
          hint={S.guide.profileOptionsHint}
          value={(field.options ?? []).join('\n')}
          onChange={(text) => {
            const options = text.split('\n');
            set({ options: options.some((option) => option.trim() !== '') ? options : undefined });
          }}
        />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Choice
        legend={S.guide.kindField}
        value={item.kind}
        options={GUIDE_PROMPT_KINDS.map((kind) => ({ value: kind, label: S.guide.kind[kind] }))}
        onChange={(kind) => update({ ...item, kind })}
      />
      <TextArea label={item.kind === 'aspect' ? S.guide.aspectTextField : S.guide.textField} value={item.text} onChange={(text) => update({ ...item, text })} />
      <TextArea label={S.guide.probesField} hint={S.guide.oneLine} value={item.probes.join('\n')} onChange={(text) => update({ ...item, probes: text === '' ? [] : text.split('\n') })} />
    </div>
  );
}

export function GuideSection({ draft, change, canEdit, list, consentLanguage }: Common & { consentLanguage: InterviewLanguage }) {
  const announce = useAnnounce();
  const focus = list('guide');
  const add = (item: GuideItem) => {
    change((d) => ({ ...d, guide: [...d.guide, item] }));
    focus.onActive(draft.guide.length);
  };
  const prompt = (kind: (typeof GUIDE_PROMPT_KINDS)[number]): GuideItem => ({ id: freeId(kind, draft.guide), kind, text: '', probes: [] });

  const toConsent = (index: number) => {
    const item = draft.guide[index];
    const words = item.kind === 'profile' ? item.field.label : item.text;
    change((d) => ({
      ...d,
      guide: d.guide.filter((_, i) => i !== index),
      consent: { ...d.consent, blocks: [...d.consent.blocks, { text: { [consentLanguage]: words } }] },
    }));
    announce(`Moved to the consent page as block ${draft.consent.blocks.length + 1}.`);
  };

  return (
    <Section id="guide" title={S.guide.title} intro={S.guide.intro} className="max-w-[44rem]">
      <BlockList
        name="guide"
        label={S.guide.title}
        items={draft.guide}
        onChange={(guide) => change((d) => ({ ...d, guide }))}
        canEdit={canEdit}
        {...focus}
        describe={(_item, index) => S.guide.item(index)}
        renderView={(item) => <GuideItemView item={item} />}
        renderEditor={({ item, update }) => <GuideItemEditor item={item} update={update} />}
        transfer={{ label: S.guide.toConsent, onTransfer: toConsent }}
      />
      {canEdit ? (
        <div className="flex flex-wrap items-start gap-x-6 gap-y-1">
          <AddMenu
            label={S.guide.add}
            options={[
              { label: S.guide.kind.question, onSelect: () => add(prompt('question')) },
              { label: S.guide.kind.aspect, onSelect: () => add(prompt('aspect')) },
              { label: S.guide.kind.opening, onSelect: () => add(prompt('opening')) },
              { label: S.guide.kind.closing, onSelect: () => add(prompt('closing')) },
              {
                label: `${S.guide.kind.profile} (${S.guide.profileLabel.toLowerCase()})`,
                onSelect: () => add({ id: freeId('profile', draft.guide), kind: 'profile', field: { label: '', extractionHint: '', required: false } }),
              },
            ]}
          />
          <div>
            <PasteTarget
              label={S.paste.guide}
              hint={S.paste.guideHint}
              split={splitGuide}
              onAdd={(lines) => {
                change((d) => {
                  const guide = [...d.guide];
                  for (const text of lines) guide.push({ id: freeId('question', guide), kind: 'question', text, probes: [] });
                  return { ...d, guide };
                });
                announce(S.paste.addedGuide(lines.length));
              }}
            />
          </div>
        </div>
      ) : null}
    </Section>
  );
}

export function InstructionsSection({ draft, change, canEdit, list }: Common) {
  const focus = list('instructions');
  const add = (block: { title: string; text: string }) => {
    change((d) => ({ ...d, instructions: [...d.instructions, { ...block }] }));
    focus.onActive(draft.instructions.length);
  };
  return (
    <Section id="instructions" title={S.instructions.title} intro={S.instructions.intro} className="max-w-[44rem]">
      <BlockList
        name="instructions"
        label={S.instructions.title}
        items={draft.instructions}
        onChange={(instructions) => change((d) => ({ ...d, instructions }))}
        canEdit={canEdit}
        {...focus}
        describe={(_block, index) => S.instructions.block(index)}
        renderView={(block) => (
          <span className="block space-y-0.5">
            <span className={`block font-semibold ${body}`}>{block.title}</span>
            <span className={`line-clamp-2 whitespace-pre-wrap ${muted}`}>{block.text}</span>
          </span>
        )}
        renderEditor={({ item, update }) => (
          <div className="space-y-3">
            <TextField label={S.instructions.titleField} value={item.title} onChange={(title) => update({ ...item, title })} />
            <TextArea label={S.instructions.textField} rows={4} value={item.text} onChange={(text) => update({ ...item, text })} />
          </div>
        )}
      />
      {canEdit ? (
        <AddMenu
          label={S.instructions.add}
          options={[
            { label: S.instructions.ownText, onSelect: () => add({ title: '', text: '' }) },
            ...STARTING_INSTRUCTIONS.map((start) => ({ label: start.title, onSelect: () => add(start) })),
          ]}
        />
      ) : null}
    </Section>
  );
}

export function ThankYouSection({ draft, change, canEdit, language, setLanguage }: Common & {
  language: InterviewLanguage;
  setLanguage: (language: InterviewLanguage) => void;
}) {
  const tag = LANGUAGE_TAGS[language];
  const preview = (
    <PreviewToggle title={S.thankYou.preview} language={language}>
      <ThankYouPage text={textIn(draft.thankYou, language)} contact={draft.researcherContact} language={language} />
    </PreviewToggle>
  );
  return (
    <Section id="thank-you" title={S.thankYou.title} intro={S.thankYou.intro} aside={preview}>
      <LanguageSwitch languages={draft.languages} value={language} onChange={setLanguage} />
      {canEdit ? (
        <>
          <TextArea
            id="thank-you-text"
            label={`${S.thankYou.field} (${languageName(language)})`}
            lang={tag}
            voice="words"
            rows={3}
            value={draft.thankYou[language] ?? ''}
            onChange={(words) => change((d) => ({ ...d, thankYou: withText(d.thankYou, language, words) }))}
          />
          <TextField
            id="researcher-contact"
            label={S.thankYou.contact}
            value={draft.researcherContact ?? ''}
            onChange={(researcherContact) => change((d) => ({ ...d, researcherContact }))}
          />
        </>
      ) : (
        <div className="space-y-2">
          {textIn(draft.thankYou, language) === null
            ? <Gap lang="en">{S.thankYou.noText(language)}</Gap>
            : <Verbatim lang={tag} size="prose" className="whitespace-pre-wrap text-ink-900">{draft.thankYou[language]}</Verbatim>}
          {draft.researcherContact ? <p className={body}>{S.thankYou.contact}: {draft.researcherContact}</p> : null}
        </div>
      )}
    </Section>
  );
}

export function AboutSection({ draft, change, canEdit, list, fold }: Common & { fold: SectionFold }) {
  const focus = list('topics');
  return (
    <Section id="about" title={S.about.title} intro={S.about.intro} fold={fold} className="max-w-[44rem]">
      {canEdit ? (
        <>
          <TextArea id="research-question" label={S.about.researchQuestion} value={draft.researchQuestion} onChange={(researchQuestion) => change((d) => ({ ...d, researchQuestion }))} />
          <TextArea id="description" label={S.about.description} rows={3} value={draft.description} onChange={(description) => change((d) => ({ ...d, description }))} />
        </>
      ) : (
        <dl className="space-y-3">
          <div><dt><Label>{S.about.researchQuestion}</Label></dt><dd className={`whitespace-pre-wrap ${body}`}>{draft.researchQuestion}</dd></div>
          <div><dt><Label>{S.about.description}</Label></dt><dd className={`whitespace-pre-wrap ${body}`}>{draft.description}</dd></div>
        </dl>
      )}
      <div>
        <Label>{S.about.topics}</Label>
        <BlockList
          name="topics"
          label={S.about.topics}
          items={draft.topicAreas}
          onChange={(topicAreas) => change((d) => ({ ...d, topicAreas }))}
          canEdit={canEdit}
          {...focus}
          describe={(_topic, index) => S.about.topic(index)}
          renderView={(topic) => <span className={body}>{topic}</span>}
          renderEditor={({ item, update }) => <TextField label={S.about.topicField} value={item} onChange={update} />}
        />
        {canEdit ? (
          <AddMenu label={S.about.addTopic} options={[{
            label: S.about.topicField,
            onSelect: () => { change((d) => ({ ...d, topicAreas: [...d.topicAreas, ''] })); focus.onActive(draft.topicAreas.length); },
          }]} />
        ) : null}
      </div>
    </Section>
  );
}

export function CodebookSection({ draft, change, canEdit, list, personId, fold }: Common & { personId: string; fold: SectionFold }) {
  const focus = list('codebook');
  const codebook = draft.reading.codebook;
  const setCodebook = (next: Code[]) => change((d) => ({ ...d, reading: { ...d.reading, codebook: next } }));
  return (
    <Section id="codebook" title={S.codebook.title} intro={S.codebook.intro} fold={fold} className="max-w-[44rem]">
      {codebook.length === 0 ? <p className={muted}>{S.codebook.empty}</p> : null}
      <BlockList
        name="codebook"
        label={S.codebook.title}
        items={codebook}
        onChange={setCodebook}
        canEdit={canEdit}
        {...focus}
        describe={(_code, index) => S.codebook.code(index)}
        renderView={(code) => (
          <span className="block">
            <span className={`block font-semibold ${body}`}>{code.label}</span>
            {code.definition ? <span className={`block ${muted}`}>{code.definition}</span> : null}
          </span>
        )}
        renderEditor={({ item, update }) => (
          <div className="space-y-3">
            <TextField label={S.codebook.label} value={item.label} onChange={(label) => update({ ...item, label })} />
            <TextArea
              label={S.codebook.definition}
              value={item.definition ?? ''}
              onChange={(definition) => {
                const { definition: _previous, ...rest } = item;
                update(definition === '' ? rest : { ...rest, definition });
              }}
            />
          </div>
        )}
      />
      {canEdit ? (
        <AddMenu label={S.codebook.add} options={[{
          label: S.codebook.label,
          onSelect: () => { setCodebook([...codebook, { id: freeId('code', codebook), label: '', addedBy: personId }]); focus.onActive(codebook.length); },
        }]} />
      ) : null}
    </Section>
  );
}

export type OfferSetting = 'voice' | 'interviewerVoice' | 'unfinished' | 'stimulus' | 'observeInteractions';

/** The consent sentence a setting has, if any. */
export function sentenceFor(draft: Protocol): { offer: SentenceOffer; text: StartingText; setting: OfferSetting }[] {
  const source = draft.stimulus?.source;
  return [
    ...(draft.voice !== 'off' ? [{ offer: `voice:${draft.voice}` as SentenceOffer, text: VOICE_SENTENCES[draft.voice], setting: 'voice' as const }] : []),
    ...(draft.interviewerVoice === 'provider' ? [{ offer: 'interviewerVoice:provider' as SentenceOffer, text: INTERVIEWER_VOICE_SENTENCES.provider, setting: 'interviewerVoice' as const }] : []),
    ...(draft.unfinished === 'keep' ? [{ offer: 'unfinished:keep' as SentenceOffer, text: STARTING_CONSENT_BLOCKS.keepUnfinished.text, setting: 'unfinished' as const }] : []),
    ...(draft.stimulus ? [{ offer: 'stimulus' as SentenceOffer, text: STARTING_CONSENT_BLOCKS.aboutStimulus.text, setting: 'stimulus' as const }] : []),
    ...(source?.kind === 'html' && source.observeInteractions ? [{ offer: 'stimulus:observed' as SentenceOffer, text: aboutObservedStimulus, setting: 'observeInteractions' as const }] : []),
  ];
}

/** True when a consent block already holds the sentence in some study language. */
const onPage = (draft: Protocol, text: StartingText) =>
  draft.consent.blocks.some((block) => draft.languages.some((language) => {
    const sentence = text[language];
    return sentence !== undefined && (block.text[language] ?? '').includes(sentence);
  }));

export function SentenceOfferLine({ draft, setting, used, onUse, added }: {
  draft: Protocol;
  setting: OfferSetting;
  used: readonly SentenceOffer[];
  onUse: (offer: SentenceOffer, text: StartingText) => void;
  added: { offer: SentenceOffer; index: number } | null;
}) {
  const offer = sentenceFor(draft).find((candidate) => candidate.setting === setting);
  if (!offer) return null;
  if (added?.offer === offer.offer) return <p className={muted} role="status">{S.settings.addedSentence(added.index)}</p>;
  if (used.includes(offer.offer) || onPage(draft, offer.text)) return null;
  const first = draft.languages[0];
  return (
    <div className="mt-3 space-y-2 pl-3">
      <p className={muted}>{S.settings.sentence}</p>
      <Verbatim lang={LANGUAGE_TAGS[first]} size="prose" className="text-ink-700">{offer.text[first]}</Verbatim>
      <Button onClick={() => onUse(offer.offer, offer.text)}>
        {S.settings.addSentence}
      </Button>
    </div>
  );
}

/** What the settings hold, in one line, for the folded section. */
/** The closed Settings section in one line of facts: "English and French · Gemini 4 Neon · …". */
export function settingsSummary(draft: Protocol): ReactNode {
  const s = S.settings;
  return <Facts className="text-body" items={[
    draft.languages.map(languageName).join(' and '),
    oneModel(draft) ? modelName(draft.models.interview) : `${modelName(draft.models.interview)} for the interviewer`,
    s.voiceShort[draft.voice],
    ...(draft.interviewerVoice && draft.interviewerVoice !== 'off' ? [s.interviewerVoiceShort[draft.interviewerVoice]] : []),
    s.unfinishedShort[draft.unfinished],
  ]} />;
}

export function SettingsSection({ draft, change, canEdit, list, usedOffers, onUseOffer, addedOffer, fold }: Common & {
  usedOffers: readonly SentenceOffer[];
  onUseOffer: (offer: SentenceOffer, text: StartingText) => void;
  addedOffer: { offer: SentenceOffer; index: number } | null;
  fold: SectionFold;
}) {
  const [adding, setAdding] = useState<InterviewLanguage | ''>('');
  const focus = list('languages');
  const s = S.settings;
  const notOffered = INTERVIEW_LANGUAGES.filter((language) => !draft.languages.includes(language));
  const offerProps = { draft, used: usedOffers, onUse: onUseOffer, added: addedOffer };

  const voiceModes =
    draft.models.interview.provider === 'gemini'
    || draft.models.interview.provider === 'openai'
    || draft.voice === 'provider'
      ? VOICE_INPUT_MODES
      : VOICE_INPUT_MODES.filter((mode) => mode !== 'provider');

  if (!canEdit) {
    return (
      <Section id="settings" title={s.title} fold={fold} className="max-w-[44rem]">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <dt><Label>{s.languages}</Label></dt><dd className={body}>{draft.languages.map(languageName).join(', ')}</dd>
        </dl>
        <Models draft={draft} change={change} canEdit={false} />
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <dt><Label>{s.reasoning}</Label></dt><dd className={body}>{optionWords(s.reasoningLevel[draft.conversationReasoning])}</dd>
          <dt><Label>{s.voice}</Label></dt><dd className={body}>{optionWords(s.voiceMode[draft.voice])}</dd>
          <dt><Label>{s.interviewerVoice}</Label></dt><dd className={body}>{optionWords(s.interviewerVoiceMode[draft.interviewerVoice ?? 'off'])}</dd>
          <dt><Label>{s.unfinished}</Label></dt><dd className={body}>{optionWords(s.unfinishedMode[draft.unfinished])}</dd>
          <dt><Label>{s.focus}</Label></dt><dd className={`whitespace-pre-wrap ${body}`}>{draft.reading.focus}</dd>
          <dt><Label>{s.readingLanguage}</Label></dt><dd className={body}>{languageName(draft.reading.language)}</dd>
        </dl>
      </Section>
    );
  }

  return (
    <Section id="settings" title={s.title} fold={fold} className="max-w-[44rem]">
      <div className="space-y-2">
        <h3 className="font-sans text-body font-semibold text-ink-900">{s.languages}</h3>
        <p className={muted}>{s.languagesIntro}</p>
        <BlockList
          name="languages"
          label={s.languages}
          items={draft.languages}
          onChange={(languages) => change((d) => ({ ...d, languages: languages as Protocol['languages'] }))}
          canEdit={draft.languages.length > 1}
          canRemove={draft.languages.length > 1}
          {...focus}
          describe={(language) => languageName(language)}
          renderView={(language) => <span className={body}>{languageName(language)}</span>}
          renderEditor={({ item }) => <p className={body}>{languageName(item)}</p>}
        />
        {notOffered.length > 0 ? (
          <div className="flex flex-wrap items-end gap-3 pt-2">
            <Select
              label={s.chooseLanguage}
              value={adding}
              options={[{ value: '', label: '—' }, ...notOffered.map((language) => ({ value: language, label: languageName(language) }))]}
              onChange={(language) => setAdding(language)}
            />
            <Button
              disabled={adding === ''}
              onClick={() => {
                if (adding === '') return;
                change((d) => ({ ...d, languages: [...d.languages, adding] }));
                setAdding('');
              }}
            >
              {s.addLanguage}
            </Button>
          </div>
        ) : null}
      </div>

      <Models draft={draft} change={change} canEdit />

      <ChoiceList
        legend={s.reasoning}
        value={draft.conversationReasoning}
        groups={[{ options: REASONING_EFFORTS.map((effort) => ({ value: effort, ...s.reasoningLevel[effort] })) }]}
        onChange={(conversationReasoning) => change((d) => ({ ...d, conversationReasoning }))}
      />

      <div>
        <ChoiceList
          legend={s.voice}
          value={draft.voice}
          groups={[{ options: voiceModes.map((mode) => ({ value: mode, ...s.voiceMode[mode] })) }]}
          onChange={(voice) => change((d) => ({ ...d, voice }))}
        />
        <SentenceOfferLine {...offerProps} setting="voice" />
      </div>

      <div>
        <ChoiceList
          legend={s.interviewerVoice}
          value={draft.interviewerVoice ?? 'off'}
          groups={[{ options: INTERVIEWER_VOICE_MODES.map((mode) => ({ value: mode, ...s.interviewerVoiceMode[mode] })) }]}
          // Off is the absence of the setting, as a stored version reads it.
          onChange={(mode) => change(({ interviewerVoice: _previous, ...d }) => (mode === 'off' ? d : { ...d, interviewerVoice: mode }))}
        />
        <SentenceOfferLine {...offerProps} setting="interviewerVoice" />
      </div>

      <div>
        <ChoiceList
          legend={s.unfinished}
          value={draft.unfinished}
          groups={[{ options: (['discard', 'keep'] as const).map((mode) => ({ value: mode, ...s.unfinishedMode[mode] })) }]}
          onChange={(unfinished) => change((d) => ({ ...d, unfinished }))}
        />
        <SentenceOfferLine {...offerProps} setting="unfinished" />
      </div>

      <div className="space-y-3">
        <h3 className="font-sans text-body font-semibold text-ink-900">{s.reading}</h3>
        <TextArea id="reading-focus" label={s.focus} rows={4} value={draft.reading.focus} onChange={(focusText) => change((d) => ({ ...d, reading: { ...d.reading, focus: focusText } }))} />
        <Select
          label={s.readingLanguage}
          value={draft.reading.language}
          options={INTERVIEW_LANGUAGES.map((language) => ({ value: language, label: languageName(language) }))}
          onChange={(language) => change((d) => ({ ...d, reading: { ...d.reading, language } }))}
        />
      </div>
    </Section>
  );
}
