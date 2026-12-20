'use client';

import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Stage, useAnnounce, useFocusNext } from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { canonicalValue, extractInterviewProtocol, type InterviewProtocolSlice } from '@/lib/protocol/slices';
import { inLanguages } from '@/lib/protocol/startingTexts';
import type { GuideItem, LocalizedText, Protocol } from '@/lib/protocol/types';
import type { ProviderCatalog } from '@/lib/providers/catalogTypes';
import type { SentenceOffer } from './draftStore';
import {
  ConsentSection,
  consentStageSummary,
  FramingContext,
  GuideSection,
  guideSummary,
  InterviewerStageContent,
  interviewerSummary,
  LanguagesSection,
  ParticipantPagesAside,
  ProtocolPreview,
  ThankYouSection,
  VoiceStageContent,
  voiceStageSummary,
  type Change,
} from './sections';
import type { UploadStudyStimulus } from './stimulusApi';
import { StimulusSection } from './StimulusSection';
import { S } from './strings';

export const STAGE_IDS = ['guide', 'stimulus', 'interviewer', 'consent', 'voice'] as const;
export type StageId = (typeof STAGE_IDS)[number];

export function stageFromHash(hash: string): StageId | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (raw === 'instructions') return 'interviewer';
  return (STAGE_IDS as readonly string[]).includes(raw) ? (raw as StageId) : null;
}

const STARTING_OPENING_TEXT = 'Invite them to describe their own situation.';
const STARTING_CLOSING_TEXT = 'Ask whether there is anything else they want to add.';

/**
 * True when the guide has no researcher questions yet: either completely empty
 * (`guide.length === 0`) or still holding only the untouched two-line starting
 * opening/closing stub from `createStudy` / `startingProtocol`.
 */
export function isInitialGuideUnconfigured(guide: readonly GuideItem[]): boolean {
  if (guide.length === 0) return true;
  if (guide.length !== 2) return false;
  const [first, second] = guide;
  return (
    first.kind === 'opening'
    && first.text === STARTING_OPENING_TEXT
    && first.probes.length === 0
    && second.kind === 'closing'
    && second.text === STARTING_CLOSING_TEXT
    && second.probes.length === 0
  );
}

function projectLocalized(words: LocalizedText, languages: readonly InterviewLanguage[]): Record<string, string | undefined> {
  const projected: Record<string, string | undefined> = {};
  for (const lang of languages) {
    if (words[lang] !== undefined) projected[lang] = words[lang];
  }
  return projected;
}

function normalizedStimulus(slice: InterviewProtocolSlice) {
  if (!slice.stimulus) return undefined;
  return {
    title: slice.stimulus.title,
    task: slice.stimulus.task,
    source:
      slice.stimulus.source.kind === 'url'
        ? { kind: 'url' as const, url: slice.stimulus.source.url.trim() }
        : {
            kind: 'html' as const,
            stimulusId: slice.stimulus.source.stimulusId,
            sha256: slice.stimulus.source.sha256,
            ...(slice.stimulus.source.observeInteractions === true ? { observeInteractions: true } : {}),
          },
  };
}

function normalizedConsent(slice: InterviewProtocolSlice) {
  const contact =
    typeof slice.researcherContact === 'string' && slice.researcherContact.trim() !== ''
      ? slice.researcherContact
      : undefined;
  return {
    languages: slice.languages,
    consent: {
      label: projectLocalized(slice.consent.label, slice.languages),
      blocks: slice.consent.blocks.map((block) => ({ text: projectLocalized(block.text, slice.languages) })),
      acceptLabel: projectLocalized(slice.consent.acceptLabel, slice.languages),
    },
    thankYou: projectLocalized(slice.thankYou, slice.languages),
    ...(contact !== undefined ? { researcherContact: contact } : {}),
  };
}

const canonicalJson = (value: unknown): string => JSON.stringify(canonicalValue(value));

/** Per-stage dirty flags comparing `draft` against `saved` across all 5 progressive stages. */
export function computeStageDirty(draft: Protocol, saved: Protocol | undefined): Record<StageId, boolean> {
  if (!saved) {
    return { guide: false, stimulus: false, interviewer: false, consent: false, voice: false };
  }
  const d = extractInterviewProtocol(draft);
  const s = extractInterviewProtocol(saved);
  return {
    guide: canonicalJson(d.guide) !== canonicalJson(s.guide),
    stimulus: canonicalJson(normalizedStimulus(d)) !== canonicalJson(normalizedStimulus(s)),
    interviewer:
      canonicalJson({ instructions: d.instructions, model: d.model, conversationReasoning: d.conversationReasoning })
      !== canonicalJson({ instructions: s.instructions, model: s.model, conversationReasoning: s.conversationReasoning }),
    consent: canonicalJson(normalizedConsent(d)) !== canonicalJson(normalizedConsent(s)),
    voice:
      canonicalJson({ voice: d.voice, interviewerVoice: d.interviewerVoice, unfinished: d.unfinished })
      !== canonicalJson({ voice: s.voice, interviewerVoice: s.interviewerVoice, unfinished: s.unfinished }),
  };
}

export interface DocumentState {
  consentLanguage: InterviewLanguage;
  setConsentLanguage: (language: InterviewLanguage) => void;
  thankYouLanguage: InterviewLanguage;
  setThankYouLanguage: (language: InterviewLanguage) => void;
  openStage: StageId | null;
  setOpenStage: (next: StageId | null) => void;
}

/** The state a document keeps while it is shown: the languages shown and the single open progressive stage. */
export function useDocumentState(initialProtocol: Pick<Protocol, 'languages' | 'guide'>): DocumentState {
  const [consentLanguage, setConsentLanguage] = useState<InterviewLanguage>(initialProtocol.languages[0]);
  const [thankYouLanguage, setThankYouLanguage] = useState<InterviewLanguage>(initialProtocol.languages[0]);
  const [openStage, setOpenStage] = useState<StageId | null>(() => {
    const hashed = typeof window !== 'undefined' ? stageFromHash(window.location.hash) : null;
    if (hashed !== null) return hashed;
    return isInitialGuideUnconfigured(initialProtocol.guide) ? 'guide' : null;
  });
  return {
    consentLanguage,
    setConsentLanguage,
    thankYouLanguage,
    setThankYouLanguage,
    openStage,
    setOpenStage,
  };
}

/**
 * The Interview protocol as a guide-first progressive single-sheet document:
 * shared study framing context at top, followed by 5 numbered stages
 * (1. Interview guide with live protocol preview, 2. Prototype or stimulus,
 * 3. Live AI interviewer, 4. Participant consent and ending with PaperFrame
 * previews, 5. Voice and unfinished interviews). At most one stage is open at
 * a time while editing (Law 7); readers and historical versions render all
 * stages open without edit controls (Law 6).
 */
export function ProtocolDocument({
  studyId,
  studyStored = true,
  historical = false,
  draftResetEpoch = 0,
  draft,
  saved,
  change,
  canEdit,
  state,
  catalog = null,
  offers,
  onTry,
  stageTryRef,
  uploadStimulus,
  onInlineHtml,
}: {
  studyId: string;
  studyStored?: boolean;
  historical?: boolean;
  draftResetEpoch?: number;
  draft: Protocol;
  saved?: Protocol;
  change: Change;
  canEdit: boolean;
  state: DocumentState;
  catalog?: ProviderCatalog | null;
  /** The consent sentences settings may offer; absent for a reader. */
  offers?: {
    used: readonly SentenceOffer[];
    onUsed: (offer: SentenceOffer) => void;
  };
  onTry?: () => void;
  stageTryRef?: Ref<HTMLButtonElement>;
  uploadStimulus?: UploadStudyStimulus;
  onInlineHtml?: (stimulusId: string, html: string) => void;
}) {
  const announce = useAnnounce();
  const [addedOffer, setAddedOffer] = useState<{ offer: SentenceOffer; index: number; blocks: Protocol['consent']['blocks'] } | null>(null);
  const { openStage, setOpenStage } = state;

  const headingRefs = useRef<Record<StageId, HTMLHeadingElement | null>>({
    guide: null,
    stimulus: null,
    interviewer: null,
    consent: null,
    voice: null,
  });
  const focusStage = useFocusNext<StageId>((id) => headingRefs.current[id]);
  const focusControl = useFocusNext<'interviewer-model' | 'interviewer-effort'>((id) =>
    typeof document !== 'undefined' ? document.getElementById(id) : null,
  );

  useEffect(() => {
    if (!canEdit || typeof window === 'undefined') return;
    const onHashChange = () => {
      const target = stageFromHash(window.location.hash);
      if (!target) return;
      focusStage(target);
      setOpenStage(target);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [canEdit, focusStage, setOpenStage]);

  const isStageOpen = (id: StageId): boolean => (!canEdit ? true : openStage === id);

  const handleOpenStage = (id: StageId) => {
    setOpenStage(id);
  };

  const handleCloseStage = (id: StageId) => {
    if (openStage === id) setOpenStage(null);
  };

  const continueTo = (to: StageId) => {
    focusStage(to);
    setOpenStage(to);
  };

  const jumpToInterviewerControl = (controlId: 'interviewer-model' | 'interviewer-effort') => {
    focusControl(controlId);
    setOpenStage('interviewer');
  };

  const stageDirty = useMemo(
    () => (canEdit ? computeStageDirty(draft, saved) : { guide: false, stimulus: false, interviewer: false, consent: false, voice: false }),
    [canEdit, draft, saved],
  );

  const common = { draft, change, canEdit };
  // Language choices must name a language the draft still offers.
  const consentLanguage = draft.languages.includes(state.consentLanguage) ? state.consentLanguage : draft.languages[0];
  const thankYouLanguage = draft.languages.includes(state.thankYouLanguage) ? state.thankYouLanguage : draft.languages[0];

  const activeAddedOffer = addedOffer && addedOffer.blocks === draft.consent.blocks ? addedOffer : null;
  const handleUseOffer = (offer: SentenceOffer, text: Parameters<typeof inLanguages>[0]) => {
    const blocks = [...draft.consent.blocks, { text: inLanguages(text, draft.languages) }];
    change((d) => ({ ...d, consent: { ...d.consent, blocks } }));
    offers?.onUsed(offer);
    // "Added as block n" holds until the consent page next changes.
    setAddedOffer({ offer, index: blocks.length - 1, blocks });
    announce(S.settings.addedSentence(blocks.length - 1));
  };

  return (
    <div className="space-y-8">
      {historical ? (
        <FramingContext
          studyId={studyId}
          studyStored={studyStored}
          draft={draft}
          canEdit={canEdit}
          historical
        />
      ) : null}

      <div>
        <Stage
          id="guide"
          step={1}
          title={S.guide.title}
          intro={S.guide.intro}
          open={isStageOpen('guide')}
          onOpen={() => handleOpenStage('guide')}
          onClose={() => handleCloseStage('guide')}
          onContinue={() => continueTo('stimulus')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.guide = node; }}
          summary={guideSummary(draft)}
          dirty={stageDirty.guide}
          canEdit={canEdit}
          aside={<ProtocolPreview draft={draft} />}
        >
          <GuideSection {...common} consentLanguage={consentLanguage} />
        </Stage>

        <StimulusSection
          studyId={studyId}
          studyStored={studyStored}
          draftResetEpoch={draftResetEpoch}
          draft={draft}
          change={change}
          canEdit={canEdit}
          dirty={stageDirty.stimulus}
          open={isStageOpen('stimulus')}
          onOpen={() => handleOpenStage('stimulus')}
          onClose={() => handleCloseStage('stimulus')}
          onContinue={() => continueTo('interviewer')}
          headingRef={(node) => { headingRefs.current.stimulus = node; }}
          uploadStimulus={uploadStimulus ?? (async () => ({ status: 'unavailable' }))}
          onInlineHtml={onInlineHtml ?? (() => undefined)}
          usedOffers={offers?.used ?? []}
          addedOffer={activeAddedOffer}
          onUseOffer={handleUseOffer}
        />

        <Stage
          id="interviewer"
          step={3}
          title={S.interviewerStage.title}
          intro={S.interviewerStage.intro}
          open={isStageOpen('interviewer')}
          onOpen={() => handleOpenStage('interviewer')}
          onClose={() => handleCloseStage('interviewer')}
          onContinue={() => continueTo('consent')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.interviewer = node; }}
          summary={interviewerSummary(draft, { canEdit, onJump: jumpToInterviewerControl })}
          dirty={stageDirty.interviewer}
          canEdit={canEdit}
        >
          <InterviewerStageContent
            {...common}
            catalog={catalog}
            onTry={onTry}
            tryButtonRef={stageTryRef}
          />
        </Stage>

        <Stage
          id="consent"
          step={4}
          title={S.consentStage.title}
          intro={S.consentStage.intro}
          open={isStageOpen('consent')}
          onOpen={() => handleOpenStage('consent')}
          onClose={() => handleCloseStage('consent')}
          onContinue={() => continueTo('voice')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.consent = node; }}
          summary={consentStageSummary(draft)}
          dirty={stageDirty.consent}
          canEdit={canEdit}
          aside={(
            <ParticipantPagesAside
              draft={draft}
              consentLanguage={consentLanguage}
              thankYouLanguage={thankYouLanguage}
            />
          )}
        >
          <div className="space-y-8">
            <LanguagesSection {...common} />
            <ConsentSection
              {...common}
              language={consentLanguage}
              setLanguage={state.setConsentLanguage}
            />
            <ThankYouSection {...common} language={thankYouLanguage} setLanguage={state.setThankYouLanguage} />
          </div>
        </Stage>

        <Stage
          id="voice"
          step={5}
          title={S.voiceStage.title}
          intro={S.voiceStage.intro}
          open={isStageOpen('voice')}
          onOpen={() => handleOpenStage('voice')}
          onClose={() => handleCloseStage('voice')}
          headingRef={(node) => { headingRefs.current.voice = node; }}
          summary={voiceStageSummary(draft)}
          dirty={stageDirty.voice}
          canEdit={canEdit}
        >
          <VoiceStageContent
            draft={draft}
            change={change}
            canEdit={canEdit}
            usedOffers={offers?.used ?? []}
            addedOffer={activeAddedOffer}
            onUseOffer={handleUseOffer}
          />
        </Stage>
      </div>
    </div>
  );
}
