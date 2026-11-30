'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { inLanguages } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import { validateProtocol, type ProtocolProblem } from '@/lib/protocol/validate';
import { Announcer, useAnnounce } from './Announcer';
import { clearDraft, readDraft, readUsedOffers, writeDraft, writeUsedOffers, type DraftKey, type SentenceOffer } from './draftStore';
import { protocolDifferences } from './differences';
import { PracticeInterview } from './PracticeInterview';
import { requestPracticeTurn, type RequestPracticeTurn } from './practiceApi';
import {
  AboutSection,
  CodebookSection,
  ConsentSection,
  GuideSection,
  InstructionsSection,
  NameField,
  SettingsSection,
  ThankYouSection,
  type Change,
} from './sections';
import type { ProtocolStore, SaveReply, ShownVersion } from './store';
import { S } from './strings';

export interface ProtocolPlaceProps {
  studyId: string;
  /** The signed-in person. */
  person: { id: string; name: string | null };
  /** From the person's role in the study's project, after the sign-in is checked. A draft is restored only when true. */
  canEdit: boolean;
  /** The study's current version, or a new study's starting words before its first save. */
  start: { kind: 'saved'; version: ShownVersion } | { kind: 'new'; protocol: Protocol };
  store: ProtocolStore;
  requestTurn?: RequestPracticeTurn;
}

type NoticeState =
  | { kind: 'restored'; at: number }
  | { kind: 'refused'; problems: ProtocolProblem[] }
  | { kind: 'reply'; status: Exclude<SaveReply['status'], 'saved' | 'stale'> }
  | { kind: 'not-saved' }
  | { kind: 'stale'; current: ShownVersion };

/** Key-order-independent JSON, so a draft that says what the saved version says is not "changed". */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const when = (at: number) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at);

function versionLine(version: ShownVersion): string {
  const { revision } = version;
  return revision.createdBy === 'upgrade'
    ? S.version.upgraded(revision.revision, when(revision.createdAt))
    : S.version.saved(revision.revision, version.savedBy, when(revision.createdAt));
}

/** Where a problem is, as the place's lists and fields name it. */
function problemTarget(problem: ProtocolProblem): { list: string; index: number } | { field: string } | null {
  if (!('path' in problem)) return problem.kind === 'no-languages' ? { list: 'languages', index: 0 } : null;
  const [head, second, third] = problem.path;
  if (head === 'consent' && second === 'blocks' && typeof third === 'number') return { list: 'consent', index: third };
  if (head === 'consent' && second === 'label') return { field: 'consent-label' };
  if (head === 'consent' && second === 'acceptLabel') return { field: 'consent-accept' };
  if (head === 'thankYou') return { field: 'thank-you-text' };
  if (head === 'researcherContact') return { field: 'researcher-contact' };
  if ((head === 'guide' || head === 'instructions' || head === 'topicAreas') && typeof second === 'number') {
    return { list: head === 'topicAreas' ? 'topics' : head, index: second };
  }
  if (head === 'reading' && second === 'codebook' && typeof third === 'number') return { list: 'codebook', index: third };
  if (head === 'reading' && second === 'focus') return { field: 'reading-focus' };
  if (head === 'name' || head === 'researchQuestion' || head === 'description') {
    return { field: head === 'name' ? 'protocol-name' : head === 'researchQuestion' ? 'research-question' : 'description' };
  }
  return null;
}

function refusalWords(problems: ProtocolProblem[]): string {
  const missing = problems.filter((problem) => problem.kind === 'missing-translation');
  if (missing.length > 0) {
    const languages = [...new Set(missing.map((problem) => problem.language))];
    return S.save.missing(missing.length, languages);
  }
  if (problems.some((problem) => problem.kind === 'too-large')) return S.save.problem.tooLarge;
  if (problems.some((problem) => problem.kind === 'no-languages')) return S.save.problem.noLanguages;
  return S.save.other(problems.length);
}

/**
 * The Protocol place: the study as the researcher's words in blocks, with the
 * participant's own page beside the consent and thank-you text. One Save; the
 * draft is kept per person, study and starting version; when someone else
 * saved first, both texts are shown and the researcher chooses. Nothing merges.
 */
export function ProtocolPlace(props: ProtocolPlaceProps) {
  return (
    <Announcer>
      <Place {...props} />
    </Announcer>
  );
}

function Place({ studyId, person, canEdit, start, store, requestTurn = requestPracticeTurn }: ProtocolPlaceProps) {
  const announce = useAnnounce();
  const [base, setBase] = useState<{ number: number; protocol: Protocol; version: ShownVersion | null }>(() =>
    start.kind === 'saved'
      ? { number: start.version.revision.revision, protocol: start.version.revision.protocol, version: start.version }
      : { number: 0, protocol: start.protocol, version: null });
  const [draft, setDraft] = useState<Protocol>(base.protocol);
  const [active, setActive] = useState<{ list: string; index: number } | null>(null);
  const [consentLanguage, setConsentLanguage] = useState<InterviewLanguage>(base.protocol.languages[0]);
  const [thankYouLanguage, setThankYouLanguage] = useState<InterviewLanguage>(base.protocol.languages[0]);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [kept, setKept] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [practice, setPractice] = useState<Protocol | null>(null);
  const [usedOffers, setUsedOffers] = useState<SentenceOffer[]>([]);
  const [addedOffer, setAddedOffer] = useState<{ offer: SentenceOffer; index: number; blocks: Protocol['consent']['blocks'] } | null>(null);
  const attempt = useRef<{ key: string; body: string } | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const restoredFor = useRef<string | null>(null);

  const draftKey = useMemo<DraftKey>(() => ({ personId: person.id, studyId, startingVersion: base.number }), [person.id, studyId, base.number]);
  const dirty = canonical(draft) !== canonical(base.protocol);

  // Restore this person's draft from this starting version, once access to edit is known.
  useEffect(() => {
    if (!canEdit) return;
    const name = `${draftKey.personId}:${draftKey.studyId}:${draftKey.startingVersion}`;
    if (restoredFor.current === name) return;
    restoredFor.current = name;
    setUsedOffers(readUsedOffers(person.id, studyId));
    const stored = readDraft(draftKey);
    if (stored && canonical(stored.protocol) !== canonical(base.protocol)) {
      setDraft(stored.protocol);
      setKept(true);
      setNotice({ kind: 'restored', at: stored.at });
    }
  }, [canEdit, draftKey, base.protocol, person.id, studyId]);

  // Keep the draft while it differs from the version it started from.
  useEffect(() => {
    if (!canEdit || restoredFor.current === null) return;
    if (dirty) setKept(writeDraft(draftKey, draft, Date.now()));
    else { clearDraft(draftKey); setKept(null); }
  }, [canEdit, dirty, draft, draftKey]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (notice && notice.kind !== 'restored') noticeRef.current?.focus();
  }, [notice]);

  const change: Change = useCallback((update) => {
    setDraft((current) => update(current));
    setSavedMessage(null);
    setNotice((current) => (current?.kind === 'restored' || current?.kind === 'refused' ? null : current));
  }, []);

  const list = (name: string) => ({
    active: active?.list === name ? active.index : null,
    onActive: (index: number | null) => setActive(index === null ? (active?.list === name ? null : active) : { list: name, index }),
  });

  const showProblem = (problem: ProtocolProblem) => {
    if (problem.kind === 'missing-translation') {
      if (problem.path[0] === 'thankYou') setThankYouLanguage(problem.language);
      else setConsentLanguage(problem.language);
    }
    const target = problemTarget(problem);
    if (!target) return;
    if ('list' in target) setActive(target);
    else requestAnimationFrame(() => document.getElementById(target.field)?.focus());
  };

  const savedAs = (number: number, protocol: Protocol) => {
    clearDraft(draftKey);
    const version: ShownVersion = {
      revision: { studyId, revision: number, createdAt: Date.now(), createdBy: { by: person.id }, protocol },
      savedBy: person.name,
    };
    setBase({ number, protocol, version });
    setDraft(protocol);
    setNotice(null);
    setKept(null);
    const words = S.save.saved(number);
    setSavedMessage(words);
    announce(words);
  };

  const save = async (expectedRevision: number) => {
    const checked = validateProtocol(draft);
    if (!checked.ok) {
      setNotice({ kind: 'refused', problems: checked.problems });
      return;
    }
    const body = canonical(checked.protocol) + expectedRevision;
    if (attempt.current?.body !== body) attempt.current = { key: crypto.randomUUID(), body };
    setSaving(true);
    const reply = await store.save({ expectedRevision, protocol: checked.protocol, idempotencyKey: attempt.current.key });
    setSaving(false);
    if (reply.status === 'saved') {
      attempt.current = null;
      savedAs(reply.revision, checked.protocol);
    } else if (reply.status === 'stale') {
      setNotice({ kind: 'stale', current: reply.current });
    } else {
      if (reply.status === 'key-reused') attempt.current = null;
      setNotice({ kind: 'reply', status: reply.status });
    }
  };

  const check = async () => {
    const reply = await store.current();
    if (reply.status !== 'current') return setNotice({ kind: 'reply', status: 'unavailable' });
    const { revision } = reply.version;
    if (revision.revision === base.number) return setNotice({ kind: 'not-saved' });
    const checked = validateProtocol(draft);
    if (checked.ok && canonical(revision.protocol) === canonical(checked.protocol)) savedAs(revision.revision, checked.protocol);
    else setNotice({ kind: 'stale', current: reply.version });
  };

  const useSaved = (current: ShownVersion) => {
    clearDraft(draftKey);
    setBase({ number: current.revision.revision, protocol: current.revision.protocol, version: current });
    setDraft(current.revision.protocol);
    setNotice(null);
    setActive(null);
  };

  const tryIt = () => {
    const checked = validateProtocol(draft);
    if (!checked.ok) setNotice({ kind: 'refused', problems: checked.problems });
    else setPractice(checked.protocol);
  };

  if (practice) {
    return <PracticeInterview studyId={studyId} protocol={practice} requestTurn={requestTurn} onBack={() => setPractice(null)} />;
  }

  const common = { draft, change, canEdit, list };
  const expected = notice?.kind === 'stale' ? notice.current.revision.revision : base.number;

  return (
    <div className="mx-auto max-w-264 px-4 pt-8 sm:px-8">
      <header className="space-y-1">
        <h1 tabIndex={-1} className="font-sans text-[24px] font-semibold leading-[32px] text-ink-900 outline-none">{S.heading}</h1>
        <p className="font-sans text-[13px] leading-[20px] text-ink-500">
          {base.version ? versionLine(base.version) : S.version.notSaved}
        </p>
        {!canEdit ? <p className="font-sans text-[15px] leading-[24px] text-ink-700">{S.readOnly}</p> : null}
      </header>

      {notice ? (
        <div ref={noticeRef} tabIndex={-1} className="mt-6 outline-none">
          <PlaceNotice
            notice={notice}
            draft={draft}
            onShow={showProblem}
            onDiscard={() => { clearDraft(draftKey); setDraft(base.protocol); setNotice(null); }}
            onCheck={() => void check()}
            onRetry={() => void save(expected)}
            onUseSaved={useSaved}
            onSaveMine={() => void save(expected)}
            saving={saving}
          />
        </div>
      ) : null}

      <div className="mt-8 space-y-10">
        <NameField {...common} />
        <ConsentSection {...common} language={consentLanguage} setLanguage={setConsentLanguage} />
        <GuideSection {...common} consentLanguage={consentLanguage} />
        <InstructionsSection {...common} />
        <ThankYouSection {...common} language={thankYouLanguage} setLanguage={setThankYouLanguage} />
        <AboutSection {...common} />
        <CodebookSection {...common} personId={person.id} />
        <SettingsSection
          {...common}
          usedOffers={usedOffers}
          addedOffer={addedOffer && addedOffer.blocks === draft.consent.blocks ? addedOffer : null}
          onUseOffer={(offer, text) => {
            const blocks = [...draft.consent.blocks, { text: inLanguages(text, draft.languages) }];
            change((d) => ({ ...d, consent: { ...d.consent, blocks } }));
            const used = [...usedOffers, offer];
            setUsedOffers(used);
            writeUsedOffers(person.id, studyId, used);
            // "Added as block n" holds until the consent page next changes.
            setAddedOffer({ offer, index: blocks.length - 1, blocks });
            announce(S.settings.addedSentence(blocks.length - 1));
          }}
        />
      </div>

      {canEdit ? (
        <div data-save-bar className="sticky bottom-0 z-10 -mx-4 mt-12 border-t border-ink-300 bg-paper-0 px-4 sm:-mx-8 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
            <p className="min-w-0 flex-1 basis-60 font-sans text-[13px] leading-[20px] text-ink-700">
              {savedMessage ?? (!dirty ? S.status.noChanges : kept === true ? S.status.keptInTab : kept === false ? S.status.notKept : S.status.unsaved)}
            </p>
            <div className="flex gap-2">
              <Button type="button" onClick={tryIt}>{S.actions.tryIt}</Button>
              <Button
                type="button"
                variant="primary"
                aria-disabled={!dirty || saving}
                className={cn((!dirty || saving) && 'opacity-50')}
                onClick={() => { if (dirty && !saving) void save(base.number); }}
              >
                {saving ? S.actions.saving : S.actions.save}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PlaceNotice({ notice, draft, onShow, onDiscard, onCheck, onRetry, onUseSaved, onSaveMine, saving }: {
  notice: NoticeState;
  draft: Protocol;
  onShow: (problem: ProtocolProblem) => void;
  onDiscard: () => void;
  onCheck: () => void;
  onRetry: () => void;
  onUseSaved: (current: ShownVersion) => void;
  onSaveMine: () => void;
  saving: boolean;
}) {
  const text = 'font-sans text-[15px] leading-[24px] text-ink-900';
  const link = 'min-h-11 font-sans text-[15px] font-medium text-action underline underline-offset-2 sm:min-h-0';
  switch (notice.kind) {
    case 'restored':
      return (
        <Notice>
          <p className={text}>
            {S.save.restored(when(notice.at))}{' '}
            <button type="button" className={link} onClick={onDiscard}>{S.actions.discard}</button>
          </p>
        </Notice>
      );
    case 'refused':
      return (
        <Notice tone="error">
          <p className={text}>
            {refusalWords(notice.problems)}{' '}
            <button type="button" className={link} onClick={() => onShow(notice.problems[0])}>{S.actions.showMe}</button>
          </p>
        </Notice>
      );
    case 'not-saved':
      return <Notice><p className={text}>{S.save.notSavedAfterCheck}</p></Notice>;
    case 'reply': {
      const words = {
        'key-reused': S.save.unavailable,
        forbidden: S.save.forbidden,
        'not-found': S.save.notFound,
        held: S.save.held,
        unavailable: S.save.unavailable,
        ambiguous: S.save.ambiguous,
      }[notice.status];
      return (
        <Notice tone="error">
          <p className={text}>
            {words}{' '}
            {notice.status === 'ambiguous' ? <button type="button" className={link} onClick={onCheck}>{S.actions.check}</button> : null}
            {notice.status === 'unavailable' || notice.status === 'key-reused'
              ? <button type="button" className={link} onClick={onRetry}>{S.actions.tryAgain}</button>
              : null}
          </p>
        </Notice>
      );
    }
    case 'stale':
      return <SavedElsewhere current={notice.current} draft={draft} onUseSaved={onUseSaved} onSaveMine={onSaveMine} saving={saving} />;
  }
}

/** Someone else saved first: what their version and this draft each say where they differ, then a choice. */
function SavedElsewhere({ current, draft, onUseSaved, onSaveMine, saving }: {
  current: ShownVersion;
  draft: Protocol;
  onUseSaved: (current: ShownVersion) => void;
  onSaveMine: () => void;
  saving: boolean;
}) {
  const number = current.revision.revision;
  const differences = protocolDifferences(current.revision.protocol, draft);
  const side = (title: string, lines: { position: number | null; text: string }[]) => (
    <div>
      <h4 className="font-sans text-[13px] font-semibold leading-[20px] text-ink-900">{title}</h4>
      {lines.length === 0 ? (
        <p className="font-sans text-[15px] leading-[24px] text-ink-500">{S.stale.nothing}</p>
      ) : (
        <ul className="space-y-1">
          {lines.map((line, index) => (
            <li key={index} className="flex gap-2 font-sans text-[15px] leading-[24px] text-ink-900">
              {line.position !== null ? <span className="w-6 shrink-0 tabular-nums text-ink-500">{line.position}</span> : null}
              <span className="min-w-0 whitespace-pre-wrap">{line.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <section aria-labelledby="saved-elsewhere" className="space-y-5 border-l-2 border-ink-500 bg-paper-1 px-4 py-4">
      <h2 id="saved-elsewhere" className="font-sans text-[17px] font-semibold leading-[26px] text-ink-900">
        {S.stale.lead(current.savedBy, number)}
      </h2>
      {differences.length === 0 ? (
        <p className="font-sans text-[15px] leading-[24px] text-ink-700">{S.stale.same}</p>
      ) : (
        <div className="space-y-5">
          <h3 className="sr-only">{S.stale.lists}</h3>
          {differences.map((difference) => (
            <div key={difference.section} className="space-y-2 border-t border-ink-300 pt-3">
              <p className="font-sans text-[13px] font-semibold uppercase leading-[20px] tracking-[0.08em] text-ink-500">{difference.section}</p>
              {side(S.stale.savedVersion(number), difference.saved)}
              {side(S.stale.myDraft, difference.draft)}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => onUseSaved(current)}>{S.stale.useSaved}</Button>
        <Button type="button" variant="primary" aria-disabled={saving} onClick={() => { if (!saving) onSaveMine(); }}>{S.stale.saveMine}</Button>
      </div>
    </section>
  );
}
