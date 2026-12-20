'use client';

import { useEffect, useRef, useState, type Ref } from 'react';
import { Stage, useAnnounce, useFocusNext } from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { inLanguages } from '@/lib/protocol/startingTexts';
import type { GuideItem, Protocol } from '@/lib/protocol/types';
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
  type ListFocus,
} from './sections';
import type { UploadStudyStimulus } from './stimulusApi';
import { StimulusSection } from './StimulusSection';
import { S } from './strings';

export const STAGE_IDS = ['guide', 'stimulus', 'interviewer', 'consent', 'voice'] as const;
export type StageId = (typeof STAGE_IDS)[number];

export function stageFromHash(hash: string): StageId | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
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

export type ConsentRow = 'consent-label' | 'consent-accept';
export type ActiveRow = { list: string; index: number } | { row: ConsentRow };

export interface DocumentState {
  active: ActiveRow | null;
  setActive: (next: ActiveRow | null) => void;
  consentLanguage: InterviewLanguage;
  setConsentLanguage: (language: InterviewLanguage) => void;
  thankYouLanguage: InterviewLanguage;
  setThankYouLanguage: (language: InterviewLanguage) => void;
  opened: ReadonlySet<StageId>;
  setOpened: (next: ReadonlySet<StageId>) => void;
}

/** The state a document keeps while it is shown: the open row, the languages shown, and the open progressive stages. */
export function useDocumentState(initialProtocol: Pick<Protocol, 'languages' | 'guide'>): DocumentState {
  const [active, setActive] = useState<ActiveRow | null>(null);
  const [consentLanguage, setConsentLanguage] = useState<InterviewLanguage>(initialProtocol.languages[0]);
  const [thankYouLanguage, setThankYouLanguage] = useState<InterviewLanguage>(initialProtocol.languages[0]);
  const [opened, setOpened] = useState<ReadonlySet<StageId>>(() => {
    const hashed = typeof window !== 'undefined' ? stageFromHash(window.location.hash) : null;
    if (hashed !== null) return new Set([hashed]);
    return isInitialGuideUnconfigured(initialProtocol.guide) ? new Set<StageId>(['guide']) : new Set<StageId>();
  });
  return {
    active,
    setActive,
    consentLanguage,
    setConsentLanguage,
    thankYouLanguage,
    setThankYouLanguage,
    opened,
    setOpened,
  };
}

/**
 * The Interview protocol as a guide-first progressive single-sheet document:
 * shared study framing context at top, followed by 5 numbered stages
 * (1. Interview guide with live protocol preview, 2. Prototype or stimulus,
 * 3. Live AI interviewer, 4. Participant consent and ending with PaperFrame
 * previews, 5. Voice and unfinished interviews). Readers and historical
 * versions render all stages open without edit controls (Law 6).
 */
export function ProtocolDocument({
  studyId,
  studyStored = true,
  historical = false,
  draftResetEpoch = 0,
  draft,
  change,
  canEdit,
  state,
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
  change: Change;
  canEdit: boolean;
  state: DocumentState;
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
  const { active, setActive, opened, setOpened } = state;

  const headingRefs = useRef<Record<StageId, HTMLHeadingElement | null>>({
    guide: null,
    stimulus: null,
    interviewer: null,
    consent: null,
    voice: null,
  });
  const focusStage = useFocusNext<StageId>((id) => headingRefs.current[id]);

  useEffect(() => {
    if (!canEdit || typeof window === 'undefined') return;
    const onHashChange = () => {
      const target = stageFromHash(window.location.hash);
      if (!target) return;
      focusStage(target);
      setOpened(new Set([...opened, target]));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [canEdit, focusStage, opened, setOpened]);

  const isStageOpen = (id: StageId): boolean => (!canEdit ? true : opened.has(id));

  const openStage = (id: StageId) => {
    if (opened.has(id)) return;
    setOpened(new Set([...opened, id]));
  };

  const closeStage = (id: StageId) => {
    if (!opened.has(id)) return;
    const next = new Set(opened);
    next.delete(id);
    setActive(null);
    setOpened(next);
  };

  const continueTo = (from: StageId, to: StageId) => {
    focusStage(to);
    const next = new Set(opened);
    next.delete(from);
    next.add(to);
    setActive(null);
    setOpened(next);
  };

  const list = (name: string): ListFocus => ({
    active: active && 'list' in active && active.list === name ? active.index : null,
    onActive: (index) => setActive(
      index === null
        ? (active && 'list' in active && active.list === name ? null : active)
        : { list: name, index },
    ),
  });

  const activeConsentRow = active && 'row' in active ? active.row : null;
  const setActiveConsentRow = (row: ConsentRow | null) => setActive(
    row === null ? (active && 'row' in active ? null : active) : { row },
  );

  const common = { draft, change, canEdit, list };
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
          onOpen={() => openStage('guide')}
          onClose={() => closeStage('guide')}
          onContinue={() => continueTo('guide', 'stimulus')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.guide = node; }}
          summary={guideSummary(draft)}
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
          open={isStageOpen('stimulus')}
          onOpen={() => openStage('stimulus')}
          onClose={() => closeStage('stimulus')}
          onContinue={() => continueTo('stimulus', 'interviewer')}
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
          onOpen={() => openStage('interviewer')}
          onClose={() => closeStage('interviewer')}
          onContinue={() => continueTo('interviewer', 'consent')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.interviewer = node; }}
          summary={interviewerSummary(draft)}
          canEdit={canEdit}
        >
          <InterviewerStageContent
            {...common}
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
          onOpen={() => openStage('consent')}
          onClose={() => closeStage('consent')}
          onContinue={() => continueTo('consent', 'voice')}
          continueLabel={S.actions.continue}
          headingRef={(node) => { headingRefs.current.consent = node; }}
          summary={consentStageSummary(draft)}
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
              activeRow={activeConsentRow}
              onActiveRow={setActiveConsentRow}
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
          onOpen={() => openStage('voice')}
          onClose={() => closeStage('voice')}
          headingRef={(node) => { headingRefs.current.voice = node; }}
          summary={voiceStageSummary(draft)}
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
