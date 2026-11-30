'use client';

import { useState, type ReactNode } from 'react';
import { Button, Label, Verbatim } from '@/components/ui';
import { INTERVIEW_LANGUAGES, LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
import { splitConsent, splitGuide } from '@/lib/protocol/paste';
import {
  inLanguages,
  STARTING_CONSENT_BLOCKS,
  STARTING_INSTRUCTIONS,
  VOICE_SENTENCES,
  type StartingText,
} from '@/lib/protocol/startingTexts';
import { GUIDE_PROMPT_KINDS, JOBS, type Code, type GuideItem, type LocalizedText, type Protocol } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER, PROVIDER_MODELS, PROVIDER_OPTIONS } from '@/lib/providerRegistry';
import { REASONING_EFFORTS } from '@/lib/providers/effort';
import { VOICE_INPUT_MODES, type AIProviderType } from '@/types';
import { BlockList } from './BlockList';
import { useAnnounce } from './Announcer';
import { AddMenu, Choice, LanguageSwitch, PasteTarget, Section, TextArea, TextField } from './controls';
import type { SentenceOffer } from './draftStore';
import { ConsentPage, PreviewFrame, ThankYouPage } from './ParticipantPages';
import { S } from './strings';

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

const muted = 'font-sans text-[15px] leading-[24px] text-ink-500';
const body = 'font-sans text-[15px] leading-[24px] text-ink-900';

const withText = (text: LocalizedText, language: InterviewLanguage, words: string): LocalizedText => ({ ...text, [language]: words });

/** An id for a new guide item or code that no item in the list has. */
function freeId(prefix: string, taken: readonly { id: string }[]): string {
  const ids = new Set(taken.map((item) => item.id));
  let n = taken.length + 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

/** The participant's page, beside the words on wide screens; behind a button on narrow ones, so the words come first. */
function Preview({ title, language, children }: { title: string; language: InterviewLanguage; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
        className="min-h-11 font-sans text-[15px] font-medium text-action underline-offset-2 hover:underline lg:hidden"
      >
        {shown ? S.consent.hidePreview : S.consent.showPreview}
      </button>
      <div className={shown ? 'mt-3 lg:mt-0' : 'hidden lg:block'}>
        <PreviewFrame title={title} language={language}>{children}</PreviewFrame>
      </div>
    </>
  );
}

export function NameField({ draft, change, canEdit }: Common) {
  if (!canEdit) {
    return (
      <div>
        <Label>{S.about.name}</Label>
        <p className="mt-1 font-sans text-[24px] font-semibold leading-[32px] text-ink-900">{draft.name}</p>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <label htmlFor="protocol-name" className="block"><Label>{S.about.name}</Label></label>
      <input
        id="protocol-name"
        value={draft.name}
        onChange={(event) => change((d) => ({ ...d, name: event.target.value }))}
        className="w-full rounded-sm border border-ink-300 bg-paper-2 px-3 py-2 font-sans text-[22px] font-semibold leading-[30px] text-ink-900"
      />
    </div>
  );
}

export function ConsentSection({ draft, change, canEdit, list, language, setLanguage }: Common & {
  language: InterviewLanguage;
  setLanguage: (language: InterviewLanguage) => void;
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
    <Preview title={S.consent.preview} language={language}>
      <ConsentPage page={renderConsentPage(draft, language)} />
    </Preview>
  );

  return (
    <Section id="consent" title={S.consent.title} intro={S.consent.intro} aside={preview}>
      <LanguageSwitch languages={draft.languages} value={language} onChange={setLanguage} />
      {canEdit ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="consent-label"
            label={S.consent.label}
            lang={tag}
            value={consent.label[language] ?? ''}
            onChange={(words) => change((d) => ({ ...d, consent: { ...d.consent, label: withText(d.consent.label, language, words) } }))}
          />
          <TextField
            id="consent-accept"
            label={S.consent.accept}
            lang={tag}
            value={consent.acceptLabel[language] ?? ''}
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
            ? <span className={muted}>{S.consent.noText(language)}</span>
            : <Verbatim lang={tag} className="whitespace-pre-wrap text-[17px] leading-[28px] text-ink-900">{words}</Verbatim>;
        }}
        renderEditor={({ item, update }) => (
          <TextArea
            label={`${S.consent.blockField} (${S.languageName(language)})`}
            lang={tag}
            minRows={3}
            value={item.text[language] ?? ''}
            onChange={(words) => update({ ...item, text: withText(item.text, language, words) })}
          />
        )}
        transfer={{ label: S.consent.toGuide, onTransfer: toGuide }}
      />
      {canEdit ? (
        <div className="flex flex-wrap items-start gap-x-8 gap-y-1">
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
          <div className="pt-2">
            <PasteTarget
              label={S.paste.consent}
              hint={S.paste.consentHint(language)}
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
        <label className={`flex items-center gap-2 ${body}`}>
          <input type="checkbox" checked={field.required} onChange={(event) => set({ required: event.target.checked })} className="size-4 accent-action" />
          {S.guide.profileRequired}
        </label>
        <TextArea
          label={S.guide.profileOptions}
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
      <TextArea label={S.guide.textField} value={item.text} onChange={(text) => update({ ...item, text })} />
      <TextArea label={S.guide.probesField} value={item.probes.join('\n')} onChange={(text) => update({ ...item, probes: text === '' ? [] : text.split('\n') })} />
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
    <Section id="guide" title={S.guide.title} intro={S.guide.intro}>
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
        <div className="flex flex-wrap items-start gap-x-8 gap-y-1">
          <AddMenu
            label={S.guide.add}
            options={[
              { label: S.guide.kind.question, onSelect: () => add(prompt('question')) },
              { label: S.guide.kind.opening, onSelect: () => add(prompt('opening')) },
              { label: S.guide.kind.closing, onSelect: () => add(prompt('closing')) },
              {
                label: `${S.guide.kind.profile} (${S.guide.profileLabel.toLowerCase()})`,
                onSelect: () => add({ id: freeId('profile', draft.guide), kind: 'profile', field: { label: '', extractionHint: '', required: false } }),
              },
            ]}
          />
          <div className="pt-2">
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
    <Section id="instructions" title={S.instructions.title} intro={S.instructions.intro}>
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
            <span className={`line-clamp-3 whitespace-pre-wrap ${muted}`}>{block.text}</span>
          </span>
        )}
        renderEditor={({ item, update }) => (
          <div className="space-y-3">
            <TextField label={S.instructions.titleField} value={item.title} onChange={(title) => update({ ...item, title })} />
            <TextArea label={S.instructions.textField} minRows={4} value={item.text} onChange={(text) => update({ ...item, text })} />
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
    <Preview title={S.thankYou.preview} language={language}>
      <ThankYouPage text={textIn(draft.thankYou, language)} contact={draft.researcherContact} language={language} />
    </Preview>
  );
  return (
    <Section id="thank-you" title={S.thankYou.title} intro={S.thankYou.intro} aside={preview}>
      <LanguageSwitch languages={draft.languages} value={language} onChange={setLanguage} />
      {canEdit ? (
        <>
          <TextArea
            id="thank-you-text"
            label={`${S.thankYou.field} (${S.languageName(language)})`}
            lang={tag}
            minRows={3}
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
            ? <p className={muted}>{S.thankYou.noText(language)}</p>
            : <Verbatim lang={tag} className="whitespace-pre-wrap text-[17px] leading-[28px] text-ink-900">{draft.thankYou[language]}</Verbatim>}
          {draft.researcherContact ? <p className={body}>{S.thankYou.contact}: {draft.researcherContact}</p> : null}
        </div>
      )}
    </Section>
  );
}

export function AboutSection({ draft, change, canEdit, list }: Common) {
  const focus = list('topics');
  return (
    <Section id="about" title={S.about.title} intro={S.about.intro}>
      {canEdit ? (
        <>
          <TextArea id="research-question" label={S.about.researchQuestion} value={draft.researchQuestion} onChange={(researchQuestion) => change((d) => ({ ...d, researchQuestion }))} />
          <TextArea id="description" label={S.about.description} minRows={3} value={draft.description} onChange={(description) => change((d) => ({ ...d, description }))} />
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

export function CodebookSection({ draft, change, canEdit, list, personId }: Common & { personId: string }) {
  const focus = list('codebook');
  const codebook = draft.reading.codebook;
  const setCodebook = (next: Code[]) => change((d) => ({ ...d, reading: { ...d.reading, codebook: next } }));
  return (
    <Section id="codebook" title={S.codebook.title} intro={S.codebook.intro}>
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

/** The consent sentence a setting has, if any. */
export function sentenceFor(draft: Protocol): { offer: SentenceOffer; text: StartingText; setting: 'voice' | 'unfinished' }[] {
  return [
    ...(draft.voice !== 'off' ? [{ offer: `voice:${draft.voice}` as SentenceOffer, text: VOICE_SENTENCES[draft.voice], setting: 'voice' as const }] : []),
    ...(draft.unfinished === 'keep' ? [{ offer: 'unfinished:keep' as SentenceOffer, text: STARTING_CONSENT_BLOCKS.keepUnfinished.text, setting: 'unfinished' as const }] : []),
  ];
}

/** True when a consent block already holds the sentence in some study language. */
const onPage = (draft: Protocol, text: StartingText) =>
  draft.consent.blocks.some((block) => draft.languages.some((language) => {
    const sentence = text[language];
    return sentence !== undefined && (block.text[language] ?? '').includes(sentence);
  }));

function SentenceOfferLine({ draft, setting, used, onUse, added }: {
  draft: Protocol;
  setting: 'voice' | 'unfinished';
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
    <div className="mt-3 space-y-2 border-l border-ink-300 pl-3">
      <p className={muted}>{S.settings.sentence}</p>
      <Verbatim lang={LANGUAGE_TAGS[first]} className="text-[15px] leading-[24px] text-ink-700">{offer.text[first]}</Verbatim>
      <Button type="button" onClick={() => onUse(offer.offer, offer.text)}>
        {S.settings.addSentence}
      </Button>
    </div>
  );
}

export function SettingsSection({ draft, change, canEdit, list, usedOffers, onUseOffer, addedOffer }: Common & {
  usedOffers: readonly SentenceOffer[];
  onUseOffer: (offer: SentenceOffer, text: StartingText) => void;
  addedOffer: { offer: SentenceOffer; index: number } | null;
}) {
  const [adding, setAdding] = useState<InterviewLanguage | ''>('');
  const focus = list('languages');
  const s = S.settings;
  const notOffered = INTERVIEW_LANGUAGES.filter((language) => !draft.languages.includes(language));
  const offerProps = { draft, used: usedOffers, onUse: onUseOffer, added: addedOffer };

  if (!canEdit) {
    return (
      <Section id="settings" title={s.title}>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <dt><Label>{s.languages}</Label></dt><dd className={body}>{draft.languages.map(S.languageName).join(', ')}</dd>
          {JOBS.map((job) => (
            <div key={job} className="contents">
              <dt><Label>{s.job[job]}</Label></dt>
              <dd className={body}>{draft.models[job].provider} · <span className="font-mono text-[13px]">{draft.models[job].model}</span></dd>
            </div>
          ))}
          <dt><Label>{s.reasoning}</Label></dt><dd className={body}>{s.reasoningLevel[draft.conversationReasoning]}</dd>
          <dt><Label>{s.voice}</Label></dt><dd className={body}>{s.voiceMode[draft.voice]}</dd>
          <dt><Label>{s.unfinished}</Label></dt><dd className={body}>{s.unfinishedMode[draft.unfinished]}</dd>
          <dt><Label>{s.focus}</Label></dt><dd className={`whitespace-pre-wrap ${body}`}>{draft.reading.focus}</dd>
          <dt><Label>{s.readingLanguage}</Label></dt><dd className={body}>{S.languageName(draft.reading.language)}</dd>
        </dl>
      </Section>
    );
  }

  return (
    <Section id="settings" title={s.title}>
      <div className="space-y-2">
        <h3 className="font-sans text-[15px] font-semibold leading-[24px] text-ink-900">{s.languages}</h3>
        <p className={muted}>{s.languagesIntro}</p>
        <BlockList
          name="languages"
          label={s.languages}
          items={draft.languages}
          onChange={(languages) => change((d) => ({ ...d, languages: languages as Protocol['languages'] }))}
          canEdit
          canRemove={draft.languages.length > 1}
          {...focus}
          describe={(language) => S.languageName(language)}
          renderView={(language) => <span className={body}>{S.languageName(language)}</span>}
          renderEditor={({ item }) => <p className={body}>{S.languageName(item)}</p>}
        />
        {notOffered.length > 0 ? (
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <label className="space-y-1.5">
              <Label className="block">{s.chooseLanguage}</Label>
              <select
                value={adding}
                onChange={(event) => setAdding(event.target.value as InterviewLanguage)}
                className="min-h-11 rounded-sm border border-ink-300 bg-paper-2 px-3 font-sans text-[15px] text-ink-900 sm:min-h-9"
              >
                <option value="">—</option>
                {notOffered.map((language) => <option key={language} value={language}>{S.languageName(language)}</option>)}
              </select>
            </label>
            <Button
              type="button"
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

      <div className="space-y-3">
        <h3 className="font-sans text-[15px] font-semibold leading-[24px] text-ink-900">{s.models}</h3>
        {JOBS.map((job) => {
          const choice = draft.models[job];
          const listId = `models-${job}`;
          return (
            <fieldset key={job} className="grid gap-2 sm:grid-cols-[12rem_10rem_minmax(0,1fr)] sm:items-end">
              <legend className="sr-only">{s.job[job]}</legend>
              <p aria-hidden="true" className={`${body} sm:pb-2`}>{s.job[job]}</p>
              <label className="space-y-1">
                <Label className="block">{s.provider}</Label>
                <select
                  value={choice.provider}
                  onChange={(event) => {
                    const provider = event.target.value as AIProviderType;
                    change((d) => ({ ...d, models: { ...d.models, [job]: { provider, model: DEFAULT_MODEL_BY_PROVIDER[provider] } } }));
                  }}
                  className="min-h-11 w-full rounded-sm border border-ink-300 bg-paper-2 px-3 font-sans text-[15px] text-ink-900 sm:min-h-9"
                >
                  {PROVIDER_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <Label className="block">{s.model}</Label>
                <input
                  list={listId}
                  value={choice.model}
                  onChange={(event) => change((d) => ({ ...d, models: { ...d.models, [job]: { ...choice, model: event.target.value } } }))}
                  className="min-h-11 w-full rounded-sm border border-ink-300 bg-paper-2 px-3 font-mono text-[13px] text-ink-900 sm:min-h-9"
                />
                <datalist id={listId}>
                  {PROVIDER_MODELS[choice.provider].map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </datalist>
              </label>
            </fieldset>
          );
        })}
      </div>

      <Choice
        legend={s.reasoning}
        value={draft.conversationReasoning}
        options={REASONING_EFFORTS.map((effort) => ({ value: effort, label: s.reasoningLevel[effort] }))}
        onChange={(conversationReasoning) => change((d) => ({ ...d, conversationReasoning }))}
      />

      <div>
        <Choice
          legend={s.voice}
          value={draft.voice}
          options={VOICE_INPUT_MODES.map((mode) => ({ value: mode, label: s.voiceMode[mode] }))}
          onChange={(voice) => change((d) => ({ ...d, voice }))}
        />
        <SentenceOfferLine {...offerProps} setting="voice" />
      </div>

      <div>
        <Choice
          legend={s.unfinished}
          value={draft.unfinished}
          options={(['discard', 'keep'] as const).map((mode) => ({ value: mode, label: s.unfinishedMode[mode] }))}
          onChange={(unfinished) => change((d) => ({ ...d, unfinished }))}
        />
        <SentenceOfferLine {...offerProps} setting="unfinished" />
      </div>

      <div className="space-y-3">
        <h3 className="font-sans text-[15px] font-semibold leading-[24px] text-ink-900">{s.reading}</h3>
        <TextArea id="reading-focus" label={s.focus} minRows={4} value={draft.reading.focus} onChange={(focusText) => change((d) => ({ ...d, reading: { ...d.reading, focus: focusText } }))} />
        <label className="block space-y-1.5">
          <Label className="block">{s.readingLanguage}</Label>
          <select
            value={draft.reading.language}
            onChange={(event) => change((d) => ({ ...d, reading: { ...d.reading, language: event.target.value as InterviewLanguage } }))}
            className="min-h-11 rounded-sm border border-ink-300 bg-paper-2 px-3 font-sans text-[15px] text-ink-900 sm:min-h-9"
          >
            {INTERVIEW_LANGUAGES.map((language) => <option key={language} value={language}>{S.languageName(language)}</option>)}
          </select>
        </label>
      </div>
    </Section>
  );
}
