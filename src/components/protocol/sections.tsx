'use client';

import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Button,
  Choice,
  ChoiceList,
  Coordinate,
  Facts,
  Gap,
  Ground,
  Label,
  ModelEffortField,
  TextLink,
  Verbatim,
  useAnnounce,
  useFocusNext,
} from '@/components/ui';
import { INTERVIEW_LANGUAGES, type InterviewLanguage, LANGUAGE_TAGS, languageName } from '@/lib/i18n/languages';
import { renderConsentPage, textIn } from '@/lib/protocol/consentPage';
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
import { GUIDE_PROMPT_KINDS, type GuideItem, type LocalizedText, type Protocol } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  resolveModelDefaultEffort,
  resolveSupportedEfforts,
  type ProviderCatalog,
  type ReasoningEffort,
} from '@/lib/providers/catalogTypes';
import { INTERVIEW_DEFAULT_EFFORT, REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { INTERVIEWER_VOICE_MODES, VOICE_INPUT_MODES } from '@/types';
import { BlockList } from './BlockList';
import { LanguageSwitch, PasteTarget, Select, TextArea, TextField } from './controls';
import type { SentenceOffer } from './draftStore';
import { ConsentPage, Preview, ThankYouPage } from './ParticipantPages';
import { optionWords, S } from './strings';

export type Change = (update: (draft: Protocol) => Protocol) => void;

interface Common {
  draft: Protocol;
  change: Change;
  canEdit: boolean;
}

const muted = 'font-sans text-body text-ink-500';
const body = 'font-sans text-body text-ink-900';

const withText = (text: LocalizedText, language: InterviewLanguage, words: string): LocalizedText => ({ ...text, [language]: words });

/** An id for a new guide item that no item in the list has. */
export function freeId(prefix: string, taken: readonly { id: string }[]): string {
  const ids = new Set(taken.map((item) => item.id));
  let n = taken.length + 1;
  while (ids.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

/** Index right before any trailing `closing` items so new questions stay ahead of the closing. */
export function beforeTrailingClosingIndex(guide: readonly GuideItem[]): number {
  let index = guide.length;
  while (index > 0 && guide[index - 1]?.kind === 'closing') {
    index -= 1;
  }
  return index;
}

export type GuideInsertPlacement = 'before-closing' | 'opening-head' | 'end';

/**
 * Inserts guide items according to their structural role: questions, aspects,
 * background fields, and bulk-pasted items insert before any trailing `closing`
 * item(s); openings insert at the opening head; closings append at the end.
 */
export function insertGuideItems(
  guide: readonly GuideItem[],
  newItems: readonly GuideItem[],
  placement: GuideInsertPlacement,
): { guide: GuideItem[]; firstInsertedIndex: number } {
  let at = guide.length;
  if (placement === 'before-closing') {
    at = beforeTrailingClosingIndex(guide);
  } else if (placement === 'opening-head') {
    const firstNonOpening = guide.findIndex((item) => item.kind !== 'opening');
    at = firstNonOpening === -1 ? guide.length : firstNonOpening;
  }
  return {
    guide: [...guide.slice(0, at), ...newItems, ...guide.slice(at)],
    firstInsertedIndex: at,
  };
}

function oneLine(raw: string, maxLength = 96): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length <= maxLength ? collapsed : `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

function formatLanguages(languages: readonly InterviewLanguage[]): string {
  const names = languages.map(languageName);
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/**
 * Shared study framing context at the head of the Interview protocol sheet:
 * the research question (and description/topics on historical versions), with
 * a direct link to Overview to edit study framing.
 */
export function FramingContext({
  studyId,
  studyStored,
  draft,
  canEdit,
  historical = false,
}: {
  studyId: string;
  studyStored: boolean;
  draft: Protocol;
  canEdit: boolean;
  historical?: boolean;
}) {
  const question = draft.researchQuestion.trim();
  const description = draft.description.trim();
  return (
    <div className="max-w-[44rem] space-y-2 font-sans">
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <Label>{S.about.researchQuestion}</Label>
          {canEdit && studyStored && !historical ? (
            <TextLink id="edit-study-framing" href={`/studies/${studyId}`}>
              {question !== '' ? S.framing.editOnOverview : S.framing.addOnOverview}
            </TextLink>
          ) : null}
        </div>
        {question !== '' ? (
          <p className={`mt-1 whitespace-pre-wrap ${body}`}>{draft.researchQuestion}</p>
        ) : (
          <p className={`mt-1 ${muted}`}>{S.framing.noQuestion}</p>
        )}
      </div>
      {historical && description !== '' ? (
        <div className="space-y-1 pt-1">
          <Label className="block">{S.about.description}</Label>
          <p className={`whitespace-pre-wrap ${body}`}>{draft.description}</p>
        </div>
      ) : null}
      {historical && draft.topicAreas.length > 0 ? (
        <div className="space-y-1 pt-1">
          <Label className="block">{S.about.topics}</Label>
          <p><Facts className="text-body" items={draft.topicAreas} /></p>
        </div>
      ) : null}
    </div>
  );
}

/** The settled one-line summary for Stage 1 (Interview guide): item count + first question text. */
export function guideSummary(draft: Protocol): ReactNode {
  if (draft.guide.length === 0) return S.guide.empty;
  const firstQuestion = draft.guide.find(
    (item) => (item.kind === 'question' || item.kind === 'aspect') && item.text.trim() !== '',
  );
  const fallbackItem = draft.guide.find((item) =>
    item.kind === 'profile' ? item.field.label.trim() !== '' : item.text.trim() !== '',
  );
  const chosen = firstQuestion ?? fallbackItem;
  const quoted = chosen
    ? oneLine(chosen.kind === 'profile' ? chosen.field.label : chosen.text)
    : '';
  return (
    <Facts
      className="text-body"
      items={[S.guide.itemsCount(draft.guide.length), ...(quoted ? [quoted] : [])]}
    />
  );
}

/**
 * Live editorial protocol preview shown beside Stage 1 (`Interview guide`)
 * while open: renders the research question and numbered guide items & probes
 * as they appear in the exported `.md` file.
 */
export function ProtocolPreview({ draft }: { draft: Protocol }) {
  const question = draft.researchQuestion.trim();
  return (
    <section aria-label={S.guide.preview}>
      <Ground tone="wash" className="space-y-4 p-5 font-sans">
        <div className="space-y-1">
          <Label className="block">{S.guide.preview}</Label>
          <p className="text-body font-semibold text-ink-900">
            {draft.name.trim() || S.heading} — interview protocol
          </p>
        </div>
        <div className="space-y-1">
          <Label className="block">{S.about.researchQuestion}</Label>
          <p className={question ? 'whitespace-pre-wrap text-body text-ink-900' : 'text-body text-ink-500'}>
            {question || S.framing.noQuestion}
          </p>
        </div>
        <div className="space-y-2">
          <Label className="block">{S.guide.title}</Label>
          {draft.guide.length === 0 ? (
            <p className="text-body text-ink-500">{S.guide.empty}</p>
          ) : (
            <ol className="space-y-2.5 text-body text-ink-900">
              {draft.guide.map((item, index) => {
                const kindLabel = S.guide.kind[item.kind];
                if (item.kind === 'profile') {
                  const label = item.field.label.trim() || S.guide.untitledItem;
                  const req = item.field.required ? S.guide.required : S.guide.optional;
                  const options = (item.field.options ?? []).map((opt) => opt.trim()).filter(Boolean);
                  const suffix = options.length > 0 ? ` (${options.join(', ')})` : '';
                  return (
                    <li key={item.id}>
                      {`${index + 1}. [${kindLabel} · ${req}] ${label}${suffix}`}
                    </li>
                  );
                }
                const words = item.text.trim() || S.guide.untitledItem;
                const probes = item.probes.map((probe) => probe.trim()).filter(Boolean);
                return (
                  <li key={item.id}>
                    {`${index + 1}. [${kindLabel}] ${words}`}
                    {probes.length > 0 ? (
                      <ul className="mt-1 space-y-0.5 pl-5 text-meta text-ink-700">
                        {probes.map((probe, probeIndex) => (
                          <li key={probeIndex}>{`${S.guide.probes}: ${probe}`}</li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </Ground>
    </section>
  );
}

/** The participant's page, beside the words on wide screens; behind a button on narrow ones, so the words come first. */
function PreviewToggle({
  title,
  showLabel,
  hideLabel,
  language,
  children,
}: {
  title: string;
  showLabel: string;
  hideLabel: string;
  language: InterviewLanguage;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <Button variant="text" aria-expanded={shown} onClick={() => setShown(!shown)} className="lg:hidden">
        {shown ? hideLabel : showLabel}
      </Button>
      <div className={shown ? 'mt-3 lg:mt-0' : 'hidden lg:block'}>
        <Preview title={title} language={language}>{children}</Preview>
      </div>
    </div>
  );
}

export function ParticipantPagesAside({
  draft,
  consentLanguage,
  thankYouLanguage,
}: {
  draft: Protocol;
  consentLanguage: InterviewLanguage;
  thankYouLanguage: InterviewLanguage;
}) {
  return (
    <div className="space-y-6">
      <PreviewToggle
        title={S.consent.preview}
        showLabel={S.consent.showPreview}
        hideLabel={S.consent.hidePreview}
        language={consentLanguage}
      >
        <ConsentPage page={renderConsentPage(draft, consentLanguage)} heading="h2" />
      </PreviewToggle>
      <PreviewToggle
        title={S.thankYou.preview}
        showLabel={S.thankYou.showPreview}
        hideLabel={S.thankYou.hidePreview}
        language={thankYouLanguage}
      >
        <ThankYouPage text={textIn(draft.thankYou, thankYouLanguage)} contact={draft.researcherContact} language={thankYouLanguage} />
      </PreviewToggle>
    </div>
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

function guidePromptLabel(kind: Exclude<GuideItem['kind'], 'profile'>): string {
  switch (kind) {
    case 'aspect':
      return S.guide.aspectTextField;
    case 'opening':
      return S.guide.openingTextField;
    case 'closing':
      return S.guide.closingTextField;
    case 'question':
      return S.guide.textField;
  }
}

function GuideItemEditor({
  item,
  focused,
  update,
  onInsertQuestionAfter,
}: {
  item: GuideItem;
  focused: boolean;
  update: (next: GuideItem) => void;
  onInsertQuestionAfter: () => void;
}) {
  if (item.kind === 'profile') {
    const field = item.field;
    const set = (next: Partial<typeof field>) => update({ ...item, field: { ...field, ...next } });
    const showDetail =
      focused
      || field.extractionHint.trim() !== ''
      || field.required
      || (field.options ?? []).some((opt) => opt.trim() !== '');
    return (
      <div className="space-y-3">
        <TextField
          dataItemInput={item.id}
          label={S.guide.profileLabel}
          value={field.label}
          onChange={(label) => set({ label })}
        />
        {showDetail ? (
          <>
            <TextArea
              label={S.guide.profileHint}
              rows={1}
              value={field.extractionHint}
              onChange={(extractionHint) => set({ extractionHint })}
            />
            <label className={`flex min-h-11 items-center gap-2 md:min-h-9 ${body}`}>
              <input
                type="checkbox"
                checked={field.required}
                onChange={(event) => set({ required: event.target.checked })}
                className="size-4 accent-action"
              />
              {S.guide.profileRequired}
            </label>
            <TextArea
              label={S.guide.profileOptions}
              hint={S.guide.profileOptionsHint}
              rows={2}
              value={(field.options ?? []).join('\n')}
              onChange={(text) => {
                const options = text.split('\n');
                set({ options: options.some((option) => option.trim() !== '') ? options : undefined });
              }}
            />
          </>
        ) : null}
      </div>
    );
  }

  const showProbes = focused || item.probes.length > 0;

  return (
    <div className="space-y-2.5">
      <TextArea
        dataItemInput={item.id}
        label={guidePromptLabel(item.kind)}
        rows={1}
        value={item.text}
        onChange={(text) => update({ ...item, text })}
        onKeyDown={(event) => {
          if (item.kind !== 'question' || event.key !== 'Enter') return;
          if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          onInsertQuestionAfter();
        }}
      />
      {showProbes ? (
        <TextArea
          label={S.guide.probesField}
          hint={S.guide.oneLine}
          rows={1}
          value={item.probes.join('\n')}
          onChange={(text) => update({ ...item, probes: text === '' ? [] : text.split('\n') })}
        />
      ) : null}
    </div>
  );
}

export function GuideSection({ draft, change, canEdit, consentLanguage }: Common & { consentLanguage: InterviewLanguage }) {
  const announce = useAnnounce();
  const rootRef = useRef<HTMLDivElement>(null);
  const addQuestionRef = useRef<HTMLButtonElement>(null);
  const focusItem = useFocusNext<string>((itemId) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-item-input="${itemId}"]`),
  );
  const focusEmptyGuide = useFocusNext<true>(() => addQuestionRef.current);

  const addPlaced = (item: GuideItem, placement: GuideInsertPlacement) => {
    focusItem(item.id);
    change((d) => ({
      ...d,
      guide: insertGuideItems(d.guide, [item], placement).guide,
    }));
  };

  const addPrompt = (kind: (typeof GUIDE_PROMPT_KINDS)[number], placement: GuideInsertPlacement) => {
    addPlaced({ id: freeId(kind, draft.guide), kind, text: '', probes: [] }, placement);
  };

  const addProfile = () => {
    addPlaced(
      { id: freeId('profile', draft.guide), kind: 'profile', field: { label: '', extractionHint: '', required: false } },
      'before-closing',
    );
  };

  const insertQuestionAfter = (index: number) => {
    const item: GuideItem = { id: freeId('question', draft.guide), kind: 'question', text: '', probes: [] };
    focusItem(item.id);
    change((d) => ({
      ...d,
      guide: [...d.guide.slice(0, index + 1), item, ...d.guide.slice(index + 1)],
    }));
  };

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
    <div ref={rootRef} className="space-y-4">
      {draft.guide.length === 0 ? <p className={muted}>{S.guide.empty}</p> : null}
      <BlockList
        name="guide"
        label={S.guide.title}
        items={draft.guide}
        getKey={(item) => item.id}
        onChange={(guide) => change((d) => ({ ...d, guide }))}
        canEdit={canEdit}
        describe={(_item, index) => S.guide.item(index)}
        renderView={(item) => <GuideItemView item={item} />}
        renderEditor={({ item, index, focused, update }) => (
          <GuideItemEditor
            item={item}
            focused={focused}
            update={update}
            onInsertQuestionAfter={() => insertQuestionAfter(index)}
          />
        )}
        renderControls={({ item, update }) =>
          item.kind !== 'profile' ? (
            <Choice
              legend={S.guide.kindField}
              hideLegend
              value={item.kind}
              options={GUIDE_PROMPT_KINDS.map((kind) => ({ value: kind, label: S.guide.kind[kind] }))}
              onChange={(kind) => update({ ...item, kind })}
            />
          ) : null
        }
        transfer={{ label: S.guide.toConsent, onTransfer: toConsent }}
        onEmptyFocus={() => focusEmptyGuide(true)}
      />
      {canEdit ? (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Button ref={addQuestionRef} variant="quiet" onClick={() => addPrompt('question', 'before-closing')}>
              {S.guide.addQuestion}
            </Button>
            <Button variant="quiet" onClick={() => addPrompt('aspect', 'before-closing')}>
              {S.guide.addAspect}
            </Button>
            <Button variant="quiet" onClick={addProfile}>
              {S.guide.addProfile}
            </Button>
            <Button variant="quiet" onClick={() => addPrompt('opening', 'opening-head')}>
              {S.guide.addOpening}
            </Button>
            <Button variant="quiet" onClick={() => addPrompt('closing', 'end')}>
              {S.guide.addClosing}
            </Button>
          </div>
          <div>
            <PasteTarget
              label={S.paste.guide}
              hint={S.paste.guideHint}
              split={splitGuide}
              onAdd={(lines) => {
                change((d) => {
                  const taken = [...d.guide];
                  const created: GuideItem[] = [];
                  for (const text of lines) {
                    const nextItem: GuideItem = { id: freeId('question', taken), kind: 'question', text, probes: [] };
                    taken.push(nextItem);
                    created.push(nextItem);
                  }
                  return { ...d, guide: insertGuideItems(d.guide, created, 'before-closing').guide };
                });
                announce(S.paste.addedGuide(lines.length));
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The settled one-line summary for Stage 3 (Live AI interviewer): model
 * coordinate, official thinking effort label, instruction count, and voice
 * status — with 1-click inline shortcuts onto `#interviewer-model` and
 * `#interviewer-effort` when editable.
 */
export function interviewerSummary(
  draft: Protocol,
  options?: {
    canEdit?: boolean;
    onJump?: (controlId: 'interviewer-model' | 'interviewer-effort') => void;
  },
): ReactNode {
  const choice = draft.models.interview;
  const effort: ReasoningEffort = choice.effort ?? draft.conversationReasoning ?? INTERVIEW_DEFAULT_EFFORT;
  const effortLabel = REASONING_EFFORT_LABELS[effort];
  const thinkingWords = S.models.thinkingSummary(effortLabel);
  const voiceSummary =
    draft.interviewerVoice && draft.interviewerVoice !== 'off'
      ? `${S.settings.voiceShort[draft.voice]}, ${S.settings.interviewerVoiceSummary[draft.interviewerVoice]}`
      : S.settings.voiceShort[draft.voice];
  const jump = options?.canEdit ? options.onJump : undefined;

  return (
    <Facts
      className="text-body"
      items={[
        jump ? (
          <Button
            key="model"
            type="button"
            variant="text"
            aria-label={S.models.shortcutModel(choice.model)}
            onClick={() => jump('interviewer-model')}
          >
            <Coordinate>{choice.model}</Coordinate>
          </Button>
        ) : (
          <Coordinate key="model">{choice.model}</Coordinate>
        ),
        jump ? (
          <Button
            key="effort"
            type="button"
            variant="text"
            aria-label={S.models.shortcutThinking(effortLabel)}
            onClick={() => jump('interviewer-effort')}
          >
            {thinkingWords}
          </Button>
        ) : (
          thinkingWords
        ),
        S.interviewerStage.instructionsCount(draft.instructions.length),
        voiceSummary,
      ]}
    />
  );
}

export function InstructionsSection({ draft, change, canEdit }: Common) {
  const rootRef = useRef<HTMLElement>(null);
  const focusInstruction = useFocusNext<number>((index) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-item-input="instruction-${index}"]`),
  );

  const add = (block: { title: string; text: string }) => {
    const targetIndex = draft.instructions.length;
    focusInstruction(targetIndex);
    change((d) => ({ ...d, instructions: [...d.instructions, { ...block }] }));
  };

  return (
    <section ref={rootRef} id="instructions" aria-labelledby="instructions-heading" className="space-y-3">
      <div>
        <h3 id="instructions-heading" className="font-sans text-body font-semibold text-ink-900">
          {S.instructions.title}
        </h3>
        <p className={muted}>{S.instructions.intro}</p>
      </div>
      <BlockList
        name="instructions"
        label={S.instructions.title}
        items={draft.instructions}
        onChange={(instructions) => change((d) => ({ ...d, instructions }))}
        canEdit={canEdit}
        describe={(_block, index) => S.instructions.block(index)}
        renderView={(block) => (
          <span className="block space-y-0.5">
            <span className={`block font-semibold ${body}`}>{block.title}</span>
            <span className={`whitespace-pre-wrap ${muted}`}>{block.text}</span>
          </span>
        )}
        renderEditor={({ item, index, update }) => (
          <div className="space-y-2.5">
            <TextField
              dataItemInput={`instruction-${index}`}
              label={S.instructions.titleField}
              value={item.title}
              onChange={(title) => update({ ...item, title })}
            />
            <TextArea
              label={S.instructions.textField}
              rows={3}
              value={item.text}
              onChange={(text) => update({ ...item, text })}
            />
          </div>
        )}
      />
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-2 pt-1">
          <Button variant="quiet" onClick={() => add({ title: '', text: '' })}>
            {S.instructions.add}
          </Button>
          <Select
            label={S.instructions.starterLabel}
            value=""
            options={[
              { value: '', label: S.instructions.starterPlaceholder },
              ...STARTING_INSTRUCTIONS.map((start) => ({ value: start.title, label: start.title })),
            ]}
            onChange={(picked) => {
              const found = STARTING_INSTRUCTIONS.find((entry) => entry.title === picked);
              if (found) add(found);
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

export function InterviewerStageContent({
  draft,
  change,
  canEdit,
  catalog = null,
  onTry,
  tryButtonRef,
}: Common & {
  catalog?: ProviderCatalog | null;
  onTry?: () => void;
  tryButtonRef?: Ref<HTMLButtonElement>;
}) {
  const choice = draft.models.interview;
  const currentEffort: ReasoningEffort = choice.effort ?? draft.conversationReasoning ?? INTERVIEW_DEFAULT_EFFORT;
  const groups = useMemo(() => buildModelGroupsWithCatalog(catalog), [catalog]);
  const supportedEfforts = useMemo(
    () => resolveSupportedEfforts(catalog, choice.provider, choice.model),
    [catalog, choice.model, choice.provider],
  );
  const effortOptions = useMemo(() => buildEffortOptions(supportedEfforts), [supportedEfforts]);

  return (
    <div className="space-y-6">
      <InstructionsSection draft={draft} change={change} canEdit={canEdit} />
      <ModelEffortField<ReasoningEffort>
        idPrefix="interviewer"
        modelLabel={S.models.chooseFor.interview}
        effortLabel={S.models.thinking}
        provider={choice.provider}
        model={choice.model}
        effort={currentEffort}
        groups={groups}
        efforts={effortOptions}
        defaultModelForProvider={(provider) => DEFAULT_MODEL_BY_PROVIDER[provider]}
        customLabel={S.models.custom}
        customProviderLabel={S.models.otherProvider}
        customModelIdLabel={S.models.otherId}
        unlistedLabel={S.models.unlisted}
        canEdit={canEdit}
        onModelChange={({ provider, model }) => {
          const nextSupported = resolveSupportedEfforts(catalog, provider, model);
          const providerDefault = resolveModelDefaultEffort(catalog, provider, model);
          const coerced = coerceEffortForModel(
            currentEffort,
            nextSupported,
            INTERVIEW_DEFAULT_EFFORT,
            providerDefault,
          );
          change((d) => ({
            ...d,
            models: {
              ...d.models,
              interview: { provider, model, effort: coerced },
            },
            conversationReasoning: coerced,
          }));
        }}
        onEffortChange={(effort) => {
          change((d) => ({
            ...d,
            models: {
              ...d.models,
              interview: { ...d.models.interview, effort },
            },
            conversationReasoning: effort,
          }));
        }}
      />
      {canEdit && onTry ? (
        <div>
          <Button ref={tryButtonRef} onClick={onTry}>{S.actions.tryIt}</Button>
        </div>
      ) : null}
    </div>
  );
}

/** The settled one-line summary for Stage 4 (Participant consent and ending): languages, block count, and first consent words. */
export function consentStageSummary(draft: Protocol): ReactNode {
  const firstLang = draft.languages[0];
  const firstBlock = firstLang
    ? draft.consent.blocks.map((block) => textIn(block.text, firstLang)).find((words): words is string => words !== null)
    : undefined;
  const firstLine = firstBlock ? oneLine(firstBlock.split(/\r?\n/)[0] ?? firstBlock, 84) : '';
  return (
    <Facts
      className="text-body"
      items={[
        formatLanguages(draft.languages),
        S.consentStage.blocksCount(draft.consent.blocks.length),
        ...(firstLine ? [firstLine] : []),
      ]}
    />
  );
}

export function LanguagesSection({ draft, change, canEdit }: Common) {
  const s = S.settings;
  const notOffered = INTERVIEW_LANGUAGES.filter((language) => !draft.languages.includes(language));

  if (!canEdit) {
    return (
      <section id="languages" aria-labelledby="languages-heading" className="space-y-1">
        <h3 id="languages-heading" className="font-sans text-body font-semibold text-ink-900">{s.languages}</h3>
        <p className={body}>{draft.languages.map(languageName).join(', ')}</p>
      </section>
    );
  }

  return (
    <section id="languages" aria-labelledby="languages-heading" className="space-y-2">
      <h3 id="languages-heading" className="font-sans text-body font-semibold text-ink-900">{s.languages}</h3>
      <p className={muted}>{s.languagesIntro}</p>
      <BlockList
        name="languages"
        label={s.languages}
        items={draft.languages}
        onChange={(languages) => change((d) => ({ ...d, languages: languages as Protocol['languages'] }))}
        canEdit={draft.languages.length > 1}
        canRemove={draft.languages.length > 1}
        alwaysShowControls
        describe={(language) => languageName(language)}
        renderView={(language) => <span className={body}>{languageName(language)}</span>}
        renderEditor={({ item }) => <p className={body}>{languageName(item)}</p>}
      />
      {notOffered.length > 0 ? (
        <div className="pt-2">
          <Select<InterviewLanguage>
            id="language-to-add"
            label={s.chooseLanguage}
            value=""
            options={[
              { value: '', label: s.addTranslationPlaceholder },
              ...notOffered.map((language) => ({ value: language, label: languageName(language) })),
            ]}
            onChange={(language) => {
              if (!language) return;
              change((d) => (d.languages.includes(language) ? d : { ...d, languages: [...d.languages, language] }));
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

const STANDARD_CONSENT_OPTIONS = Object.entries(STARTING_CONSENT_BLOCKS) as readonly [
  keyof typeof STARTING_CONSENT_BLOCKS,
  (typeof STARTING_CONSENT_BLOCKS)[keyof typeof STARTING_CONSENT_BLOCKS],
][];

export function ConsentSection({ draft, change, canEdit, language, setLanguage }: Common & {
  language: InterviewLanguage;
  setLanguage: (language: InterviewLanguage) => void;
}) {
  const announce = useAnnounce();
  const rootRef = useRef<HTMLElement>(null);
  const addConsentRef = useRef<HTMLButtonElement>(null);
  const { consent } = draft;
  const tag = LANGUAGE_TAGS[language];
  const focusClause = useFocusNext<number>((index) =>
    rootRef.current?.querySelector<HTMLElement>(`[data-item-input="consent-${index}"]`),
  );
  const focusEmptyConsent = useFocusNext<true>(() => addConsentRef.current);

  const addBlock = (text: LocalizedText) => {
    const targetIndex = consent.blocks.length;
    focusClause(targetIndex);
    change((d) => ({ ...d, consent: { ...d.consent, blocks: [...d.consent.blocks, { text }] } }));
  };

  const toGuide = (index: number) => {
    const block = consent.blocks[index];
    const words = textIn(block.text, language) ?? draft.languages.map((l) => textIn(block.text, l)).find(Boolean) ?? '';
    const insertedAt = beforeTrailingClosingIndex(draft.guide);
    change((d) => {
      const movedItem: GuideItem = { id: freeId('question', d.guide), kind: 'question', text: words, probes: [] };
      return {
        ...d,
        consent: { ...d.consent, blocks: d.consent.blocks.filter((_, i) => i !== index) },
        guide: insertGuideItems(d.guide, [movedItem], 'before-closing').guide,
      };
    });
    announce(`Moved to the guide as item ${insertedAt + 1}.`);
  };

  return (
    <section ref={rootRef} id="consent-page" aria-labelledby="consent-page-heading" className="space-y-4">
      <div>
        <h3 id="consent-page-heading" className="font-sans text-body font-semibold text-ink-900">
          {S.consent.title}
        </h3>
        <p className={muted}>{S.consent.intro}</p>
      </div>
      <LanguageSwitch languages={draft.languages} value={language} onChange={setLanguage} />
      {canEdit ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="consent-label"
            label={S.consent.label}
            voice="words"
            lang={tag}
            value={consent.label[language] ?? ''}
            onChange={(words) => change((d) => ({ ...d, consent: { ...d.consent, label: withText(d.consent.label, language, words) } }))}
          />
          <TextField
            id="consent-accept"
            label={S.consent.accept}
            voice="words"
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
        describe={(_block, index) => S.consent.block(index)}
        renderView={(block) => {
          const words = textIn(block.text, language);
          return words === null
            ? <Gap lang="en">{S.consent.noText(language)}</Gap>
            : <Verbatim lang={tag} size="prose" className="whitespace-pre-wrap text-ink-900">{words}</Verbatim>;
        }}
        renderEditor={({ item, index, update }) => (
          <TextArea
            dataItemInput={`consent-${index}`}
            label={`${S.consent.blockField} (${languageName(language)})`}
            lang={tag}
            voice="words"
            rows={2}
            value={item.text[language] ?? ''}
            onChange={(words) => update({ ...item, text: withText(item.text, language, words) })}
          />
        )}
        transfer={{ label: S.consent.toGuide, onTransfer: toGuide }}
        onEmptyFocus={() => focusEmptyConsent(true)}
      />
      {canEdit ? (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
            <Button ref={addConsentRef} variant="quiet" onClick={() => addBlock({})}>
              {S.consent.add}
            </Button>
            <Select
              label={S.consent.standardLabel}
              value=""
              options={[
                { value: '', label: S.consent.standardPlaceholder },
                ...STANDARD_CONSENT_OPTIONS.map(([key, entry]) => ({ value: key, label: entry.title })),
              ]}
              onChange={(picked) => {
                const found = STANDARD_CONSENT_OPTIONS.find(([key]) => key === picked)?.[1];
                if (found) addBlock(inLanguages(found.text, draft.languages));
              }}
            />
          </div>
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
    </section>
  );
}

export function ThankYouSection({ draft, change, canEdit, language, setLanguage }: Common & {
  language: InterviewLanguage;
  setLanguage: (language: InterviewLanguage) => void;
}) {
  const tag = LANGUAGE_TAGS[language];
  return (
    <section id="thank-you" aria-labelledby="thank-you-heading" className="space-y-4">
      <div>
        <h3 id="thank-you-heading" className="font-sans text-body font-semibold text-ink-900">
          {S.thankYou.title}
        </h3>
        <p className={muted}>{S.thankYou.intro}</p>
      </div>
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
    </section>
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

/** The settled one-line summary for Stage 5 (Voice and unfinished interviews): voice input, spoken questions, and unfinished policy. */
export function voiceStageSummary(draft: Protocol): ReactNode {
  const s = S.settings;
  return (
    <Facts
      className="text-body"
      items={[
        s.voiceShort[draft.voice],
        s.interviewerVoiceSummary[draft.interviewerVoice ?? 'off'],
        s.unfinishedShort[draft.unfinished],
      ]}
    />
  );
}

export function VoiceStageContent({
  draft,
  change,
  canEdit,
  usedOffers,
  onUseOffer,
  addedOffer,
}: {
  draft: Protocol;
  change: Change;
  canEdit: boolean;
  usedOffers: readonly SentenceOffer[];
  onUseOffer: (offer: SentenceOffer, text: StartingText) => void;
  addedOffer: { offer: SentenceOffer; index: number } | null;
}) {
  const s = S.settings;
  const offerProps = { draft, used: usedOffers, onUse: onUseOffer, added: addedOffer };

  const voiceModes =
    draft.models.interview.provider === 'gemini'
    || draft.models.interview.provider === 'openai'
    || draft.voice === 'provider'
      ? VOICE_INPUT_MODES
      : VOICE_INPUT_MODES.filter((mode) => mode !== 'provider');

  if (!canEdit) {
    return (
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
        <dt><Label>{s.voice}</Label></dt><dd className={body}>{optionWords(s.voiceMode[draft.voice])}</dd>
        <dt><Label>{s.interviewerVoice}</Label></dt><dd className={body}>{optionWords(s.interviewerVoiceMode[draft.interviewerVoice ?? 'off'])}</dd>
        <dt><Label>{s.unfinished}</Label></dt><dd className={body}>{optionWords(s.unfinishedMode[draft.unfinished])}</dd>
      </dl>
    );
  }

  return (
    <div className="space-y-6">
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
    </div>
  );
}
