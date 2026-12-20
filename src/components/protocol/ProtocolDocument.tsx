'use client';

import { useState, type ReactNode } from 'react';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { inLanguages } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import { useAnnounce } from '@/components/ui';
import type { SectionFold } from '@/components/ui';
import type { SentenceOffer } from './draftStore';
import {
  AboutSection,
  CodebookSection,
  ConsentSection,
  GuideSection,
  InstructionsSection,
  ColourField,
  NameField,
  SettingsSection,
  settingsSummary,
  ThankYouSection,
  type Change,
  type ListFocus,
} from './sections';
import type { UploadStudyStimulus } from './stimulusApi';
import { StimulusSection, stimulusSummary } from './StimulusSection';
import { S } from './strings';

/** The sections a researcher does not need on every visit: closed until opened, each with one line of what it holds. */
export const FOLDED = ['about', 'stimulus', 'codebook', 'settings'] as const;
export type Folded = (typeof FOLDED)[number];

export type ConsentRow = 'consent-label' | 'consent-accept';
export type ActiveRow = { list: string; index: number } | { row: ConsentRow };

export interface DocumentState {
  active: ActiveRow | null;
  setActive: (next: ActiveRow | null) => void;
  consentLanguage: InterviewLanguage;
  setConsentLanguage: (language: InterviewLanguage) => void;
  thankYouLanguage: InterviewLanguage;
  setThankYouLanguage: (language: InterviewLanguage) => void;
  opened: ReadonlySet<Folded>;
  setOpened: (next: ReadonlySet<Folded>) => void;
}

/** The state a document keeps while it is shown: the open row, the languages shown, the opened sections. */
export function useDocumentState(languages: readonly InterviewLanguage[]): DocumentState {
  const [active, setActive] = useState<ActiveRow | null>(null);
  const [consentLanguage, setConsentLanguage] = useState<InterviewLanguage>(languages[0]);
  const [thankYouLanguage, setThankYouLanguage] = useState<InterviewLanguage>(languages[0]);
  const [opened, setOpened] = useState<ReadonlySet<Folded>>(new Set());
  return { active, setActive, consentLanguage, setConsentLanguage, thankYouLanguage, setThankYouLanguage, opened, setOpened };
}

/**
 * The protocol as a document: name and colour, consent page, interview guide,
 * interviewer instructions, thank-you page, then the folded sections. The
 * same sections show the current draft to an editor, and a version as it
 * was saved (or the current one) to a reader, without controls.
 */
export function ProtocolDocument({
  studyId,
  studyStored = true,
  draftResetEpoch = 0,
  draft,
  change,
  canEdit,
  personId,
  state,
  offers,
  uploadStimulus,
  onInlineHtml,
}: {
  studyId: string;
  studyStored?: boolean;
  draftResetEpoch?: number;
  draft: Protocol;
  change: Change;
  canEdit: boolean;
  personId: string;
  state: DocumentState;
  /** The consent sentences settings may offer; absent for a reader. */
  offers?: {
    used: readonly SentenceOffer[];
    onUsed: (offer: SentenceOffer) => void;
  };
  uploadStimulus?: UploadStudyStimulus;
  onInlineHtml?: (stimulusId: string, html: string) => void;
}) {
  const announce = useAnnounce();
  const [addedOffer, setAddedOffer] = useState<{ offer: SentenceOffer; index: number; blocks: Protocol['consent']['blocks'] } | null>(null);
  const { active, setActive, opened, setOpened } = state;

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

  const fold = (id: Folded, summary: ReactNode): SectionFold => ({
    open: opened.has(id),
    summary,
    onToggle: () => {
      const next = new Set(opened);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setOpened(next);
    },
  });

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
    <div className="space-y-10">
      <NameField {...common} />
      <ColourField {...common} studyId={studyId} />
      <ConsentSection
        {...common}
        language={consentLanguage}
        setLanguage={state.setConsentLanguage}
        activeRow={activeConsentRow}
        onActiveRow={setActiveConsentRow}
      />
      <GuideSection {...common} consentLanguage={consentLanguage} />
      <InstructionsSection {...common} />
      <ThankYouSection {...common} language={thankYouLanguage} setLanguage={state.setThankYouLanguage} />
      <AboutSection {...common} fold={fold('about', S.about.summary(draft.researchQuestion))} />
      <StimulusSection
        studyId={studyId}
        studyStored={studyStored}
        draftResetEpoch={draftResetEpoch}
        draft={draft}
        change={change}
        canEdit={canEdit}
        fold={fold('stimulus', stimulusSummary(draft))}
        uploadStimulus={uploadStimulus ?? (async () => ({ status: 'unavailable' }))}
        onInlineHtml={onInlineHtml ?? (() => undefined)}
        usedOffers={offers?.used ?? []}
        addedOffer={activeAddedOffer}
        onUseOffer={handleUseOffer}
      />
      <CodebookSection {...common} personId={personId} fold={fold('codebook', S.codebook.summary(draft.reading.codebook.map((code) => code.label)))} />
      <SettingsSection
        {...common}
        fold={fold('settings', settingsSummary(draft))}
        usedOffers={offers?.used ?? []}
        addedOffer={activeAddedOffer}
        onUseOffer={handleUseOffer}
      />
    </div>
  );
}
