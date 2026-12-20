'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionBar, Announcer, Button, Notice, StudyFrame, VersionLine, studyGround, useFocusNext, type StudyFrameProps } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import { isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { validateProtocol, type ProtocolProblem } from '@/lib/protocol/validate';
import { isSafeExternalStimulusUrl } from '@/lib/stimulus/bridge';
import { clearDraft, readDraft, readUsedOffers, tabStorage, writeDraft, writeUsedOffers, type DraftKey, type SentenceOffer } from './draftStore';
import { PracticeInterview } from './PracticeInterview';
import { requestPracticeSpeech, requestPracticeTurn, type RequestPracticeSpeech, type RequestPracticeTurn } from './practiceApi';
import { ProtocolDocument, useDocumentState, type ConsentRow, type DocumentState, type Folded } from './ProtocolDocument';
import type { Change } from './sections';
import {
  fetchStudyStimulus,
  uploadStudyStimulus,
  type ReadStudyStimulus,
  type UploadStudyStimulus,
  type UploadStudyStimulusReply,
} from './stimulusApi';
import { htmlSourceAfterUpload, stimulusUploadErrorWords } from './StimulusSection';
import type { ProtocolPort, SaveReply, StudyFound } from './store';
import { S } from './strings';
import { nameOf, savedBy } from './versions/people';
import { SavedElsewhere } from './versions/SavedElsewhere';
import { VersionsSection } from './versions/VersionsSection';
import { VersionView } from './versions/VersionView';

export interface ProtocolPlaceProps {
  /**
   * The study's frame from the shell: study, project, place, heading and the
   * person's role in the project, after `whoAmI` (a draft is restored only for
   * a role that can edit). The heading is `protocolHeading(viewing, current)`.
   */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  projectId: string;
  /** The signed-in person, from `whoAmI`. */
  person: Person;
  /** The study's current version with the reply's `people`, or a new study's starting words before its first save. */
  start: StudyFound | { status: 'new'; protocol: Protocol };
  /** The shell's, called after a save: the frame shows the study's name, which a save may change. */
  refresh?: () => void;
  port: ProtocolPort;
  /** The address of a version of this protocol, or of the current one for null. */
  versionHref: (version: number | null) => string;
  /** An earlier version opened from the versions list. */
  viewing?: number | null;
  requestTurn?: RequestPracticeTurn;
  requestSpeech?: RequestPracticeSpeech;
  uploadStimulus?: UploadStudyStimulus;
  readStimulus?: ReadStudyStimulus;
  /** This tab's storage for the draft; sessionStorage when omitted. Two tabs never share it. */
  drafts?: Storage | null;
}

/** The place's heading, for the study frame: "Protocol", or "Protocol, version 3" for an earlier version. */
export function protocolHeading(viewing: number | null | undefined, current: number): string {
  return viewing && viewing !== current ? S.versions.heading(viewing) : S.heading;
}

type NoticeState =
  | { kind: 'restored'; at: number }
  | { kind: 'refused'; problems: ProtocolProblem[] }
  | { kind: 'reply'; status: Exclude<SaveReply['status'], 'saved' | 'stale'> }
  | { kind: 'upload'; status: Exclude<UploadStudyStimulusReply['status'], 'stored'> }
  | { kind: 'not-saved' }
  | { kind: 'stale'; current: StudyRevision; people: Person[] };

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

/** Which localized section and language a validation problem belongs to, if any. */
function problemLanguage(problem: ProtocolProblem): { section: 'consent' | 'thankYou'; language: InterviewLanguage } | null {
  if (problem.kind === 'missing-translation') {
    return {
      section: problem.path[0] === 'thankYou' ? 'thankYou' : 'consent',
      language: problem.language,
    };
  }
  if (!('path' in problem)) return null;
  const [head, second, third, fourth, fifth] = problem.path;
  if (head === 'thankYou' && isInterviewLanguage(second)) {
    return { section: 'thankYou', language: second };
  }
  if (head === 'consent') {
    if ((second === 'label' || second === 'acceptLabel') && isInterviewLanguage(third)) {
      return { section: 'consent', language: third };
    }
    if (second === 'blocks' && typeof third === 'number' && fourth === 'text' && isInterviewLanguage(fifth)) {
      return { section: 'consent', language: fifth };
    }
  }
  return null;
}

function findListEditor(list: string, index: number): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(`[data-list="${list}"] li[data-index="${index}"]`);
  return row?.querySelector<HTMLElement>('[data-focus="field"] input, [data-focus="field"] textarea, [data-focus="field"] select')
    ?? row?.querySelector<HTMLElement>('[data-focus="row"]')
    ?? null;
}

/** Where a problem is, as the place's lists and fields name it, and the folded section that holds it. */
function problemTarget(problem: ProtocolProblem): { target: { list: string; index: number } | { row: ConsentRow } | { field: string }; section?: Folded } | null {
  if (!('path' in problem)) return problem.kind === 'no-languages' ? { target: { list: 'languages', index: 0 }, section: 'settings' } : null;
  const [head, second, third] = problem.path;
  if (head === 'consent' && second === 'blocks' && typeof third === 'number') return { target: { list: 'consent', index: third } };
  if (head === 'consent' && second === 'label') return { target: { row: 'consent-label' } };
  if (head === 'consent' && second === 'acceptLabel') return { target: { row: 'consent-accept' } };
  if (head === 'thankYou') return { target: { field: 'thank-you-text' } };
  if (head === 'researcherContact') return { target: { field: 'researcher-contact' } };
  if ((head === 'guide' || head === 'instructions') && typeof second === 'number') return { target: { list: head, index: second } };
  if (head === 'topicAreas' && typeof second === 'number') return { target: { list: 'topics', index: second }, section: 'about' };
  if (head === 'reading' && second === 'codebook' && typeof third === 'number') return { target: { list: 'codebook', index: third }, section: 'codebook' };
  if (head === 'reading' && second === 'focus') return { target: { field: 'reading-focus' }, section: 'settings' };
  if (head === 'name') return { target: { field: 'protocol-name' } };
  if (head === 'researchQuestion' || head === 'description') {
    return { target: { field: head === 'researchQuestion' ? 'research-question' : 'description' }, section: 'about' };
  }
  if (head === 'stimulus') {
    if (second === 'title') return { target: { field: 'stimulus-title' }, section: 'stimulus' };
    if (second === 'task') return { target: { field: 'stimulus-task' }, section: 'stimulus' };
    if (second === 'source') {
      return { target: { field: third === 'url' ? 'stimulus-url' : 'stimulus-file' }, section: 'stimulus' };
    }
  }
  return null;
}

function validateBrowserDraft(draft: Protocol): ReturnType<typeof validateProtocol> {
  const checked = validateProtocol(draft);
  if (!checked.ok) return checked;
  if (
    checked.protocol.stimulus?.source.kind === 'url'
    && typeof window !== 'undefined'
    && !isSafeExternalStimulusUrl(checked.protocol.stimulus.source.url, window.location.origin)
  ) {
    return { ok: false, problems: [{ kind: 'invalid', path: ['stimulus', 'source', 'url'] }] };
  }
  return checked;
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
 * draft is kept per person, study and starting version, in this tab only;
 * when someone else saved first, both texts are shown and the researcher
 * chooses. Nothing merges. Its earlier versions open as they were saved.
 * It renders the study's frame around itself from the shell's `frame`.
 */
export function ProtocolPlace(props: ProtocolPlaceProps) {
  return (
    <Announcer>
      <Place {...props} />
    </Announcer>
  );
}

function Place({
  frame,
  projectId,
  person,
  start,
  refresh,
  port,
  versionHref,
  viewing = null,
  requestTurn = requestPracticeTurn,
  requestSpeech = requestPracticeSpeech,
  uploadStimulus = uploadStudyStimulus,
  readStimulus = fetchStudyStimulus,
  drafts,
}: ProtocolPlaceProps) {
  const { studyId, role } = frame;
  const canEdit = role !== 'read';
  const tryButtonRef = useRef<HTMLButtonElement>(null);
  const focusTarget = useFocusNext<{ kind: 'field'; id: string } | { kind: 'list'; list: string; index: number }>((target) =>
    target.kind === 'field' ? document.getElementById(target.id) : findListEditor(target.list, target.index),
  );
  const focusTry = useFocusNext<'try'>(() => tryButtonRef.current);
  const [storage] = useState(() => (drafts === undefined ? tabStorage() : drafts));
  // `by` is who saved the base version, named by the reply that carried it.
  const [base, setBase] = useState<{ number: number; protocol: Protocol; revision: StudyRevision | null; by: string | null }>(() =>
    start.status === 'found'
      ? { number: start.current.revision, protocol: start.current.protocol, revision: start.current, by: savedBy(start.current.createdBy, start.people) }
      : { number: 0, protocol: start.protocol, revision: null, by: null });
  const [draft, setDraft] = useState<Protocol>(base.protocol);
  const draftRef = useRef(draft);
  const draftEditSeq = useRef(0);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const documentState = useDocumentState(base.protocol.languages);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [kept, setKept] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [draftResetEpoch, setDraftResetEpoch] = useState(0);
  const [practice, setPractice] = useState<Protocol | null>(null);
  const [usedOffers, setUsedOffers] = useState<SentenceOffer[]>([]);
  const [inlineHtmlById, setInlineHtmlById] = useState<Record<string, string>>({});
  const storedStimulusIds = useRef<Set<string>>(
    new Set(
      start.status === 'found' && start.current.protocol.stimulus?.source.kind === 'html'
        ? [start.current.protocol.stimulus.source.stimulusId]
        : [],
    ),
  );
  const uploadAndRememberStimulus = useCallback<UploadStudyStimulus>(async (targetStudyId, html) => {
    const reply = await uploadStimulus(targetStudyId, html);
    if (reply.status === 'stored') {
      storedStimulusIds.current.add(reply.stimulusId);
      setInlineHtmlById((prev) => (prev[reply.stimulusId] === html ? prev : { ...prev, [reply.stimulusId]: html }));
    }
    return reply;
  }, [uploadStimulus]);
  const attempt = useRef<{ key: string; body: string; protocol: Protocol; editSeq: number } | null>(null);
  const busyRef = useRef(false);
  const requestSeq = useRef(0);
  const pendingCreatedRefresh = useRef(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  // Counts what a person did that the status line now answers (a save, "Use saved version"); each one moves focus there.
  const restoredFor = useRef<string | null>(null);

  const draftKey = useMemo<DraftKey>(() => ({ personId: person.id, studyId, startingVersion: base.number }), [person.id, studyId, base.number]);
  const dirty = canonical(draft) !== canonical(base.protocol);

  // Restore this person's draft from this starting version, in this tab, once the role is known to edit.
  useEffect(() => {
    if (!canEdit) return;
    const name = `${draftKey.personId}:${draftKey.studyId}:${draftKey.startingVersion}`;
    if (restoredFor.current === name) return;
    restoredFor.current = name;
    setUsedOffers(readUsedOffers(person.id, studyId));
    const stored = readDraft(storage, draftKey);
    if (stored && canonical(stored.protocol) !== canonical(base.protocol)) {
      setDraft(stored.protocol);
      setKept(true);
      setNotice({ kind: 'restored', at: stored.at });
    }
  }, [canEdit, draftKey, base.protocol, person.id, studyId, storage]);

  // Keep the draft while it differs from the version it started from. It is promised only once written.
  useEffect(() => {
    if (!canEdit || restoredFor.current === null) return;
    if (dirty) setKept(writeDraft(storage, draftKey, draft, Date.now()));
    else { clearDraft(storage, draftKey); setKept(null); }
  }, [canEdit, dirty, draft, draftKey, storage]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // In the commit that draws it: a notice can take the place of the Save that had focus.
  useLayoutEffect(() => {
    if (notice && notice.kind !== 'restored') noticeRef.current?.focus();
  }, [notice]);

  const change: Change = useCallback((update) => {
    draftEditSeq.current += 1;
    setDraft((current) => update(current));
    setSavedMessage(null);
    setNotice((current) => (current?.kind === 'restored' || current?.kind === 'refused' ? null : current));
  }, []);

  const showProblem = (problem: ProtocolProblem, state: DocumentState) => {
    let willRender = false;
    const localized = problemLanguage(problem);
    if (localized) {
      if (localized.section === 'thankYou') {
        if (state.thankYouLanguage !== localized.language) {
          state.setThankYouLanguage(localized.language);
          willRender = true;
        }
      } else if (state.consentLanguage !== localized.language) {
        state.setConsentLanguage(localized.language);
        willRender = true;
      }
    }
    const found = problemTarget(problem);
    if (!found) return;
    if (found.section && !state.opened.has(found.section)) {
      state.setOpened(new Set([...state.opened, found.section]));
      willRender = true;
    }
    const { target } = found;
    if ('list' in target) {
      const alreadyOpen = state.active !== null && 'list' in state.active
        && state.active.list === target.list && state.active.index === target.index;
      if (!alreadyOpen) state.setActive(target);
      else if (willRender) focusTarget({ kind: 'list', list: target.list, index: target.index });
      else findListEditor(target.list, target.index)?.focus();
    } else if ('row' in target) {
      const alreadyOpen = state.active !== null && 'row' in state.active && state.active.row === target.row;
      if (!alreadyOpen) state.setActive(target);
      else if (willRender) focusTarget({ kind: 'field', id: target.row });
      else document.getElementById(target.row)?.focus();
    } else if (willRender) {
      focusTarget({ kind: 'field', id: target.field });
    } else {
      document.getElementById(target.field)?.focus();
    }
  };

  const discard = () => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attempt.current = null;
    setDraftResetEpoch((n) => n + 1);
    clearDraft(storage, draftKey);
    setDraft(base.protocol);
    setNotice(null);
    setKept(null);
    documentState.setActive(null);
    setSavedMessage(S.save.discarded);
    if (pendingCreatedRefresh.current) {
      pendingCreatedRefresh.current = false;
      refresh?.();
    }
  };

  const savedAs = (
    number: number,
    protocol: Protocol,
    alsoClearStartingVersion?: number,
    preserveDraftIfEditedAfter?: number,
  ) => {
    if (protocol.stimulus?.source.kind === 'html') {
      storedStimulusIds.current.add(protocol.stimulus.source.stimulusId);
    }
    pendingCreatedRefresh.current = false;
    clearDraft(storage, draftKey);
    if (alsoClearStartingVersion !== undefined && alsoClearStartingVersion !== draftKey.startingVersion) {
      clearDraft(storage, { personId: person.id, studyId, startingVersion: alsoClearStartingVersion });
    }
    restoredFor.current = `${person.id}:${studyId}:${number}`;
    const revision: StudyRevision = { studyId, revision: number, createdAt: Date.now(), createdBy: { by: person.id }, protocol };
    const editedInFlight = preserveDraftIfEditedAfter !== undefined && draftEditSeq.current !== preserveDraftIfEditedAfter;
    setBase({ number, protocol, revision, by: nameOf(person) });
    setNotice(null);
    if (editedInFlight) {
      if (canonical(draftRef.current) !== canonical(protocol)) {
        setKept(writeDraft(storage, { personId: person.id, studyId, startingVersion: number }, draftRef.current, Date.now()));
      } else {
        setKept(null);
      }
    } else {
      setDraft(protocol);
      setKept(null);
      setSavedMessage(S.save.saved(number));
    }
    refresh?.();
  };

  const save = async (expectedRevision: number) => {
    if (busyRef.current) return;
    const editSeqAtStart = draftEditSeq.current;
    const checked = validateBrowserDraft(draftRef.current);
    if (!checked.ok) {
      setNotice({ kind: 'refused', problems: checked.problems });
      return;
    }

    const htmlSource = checked.protocol.stimulus?.source.kind === 'html'
      ? checked.protocol.stimulus.source
      : null;
    const pendingHtml = htmlSource && !storedStimulusIds.current.has(htmlSource.stimulusId)
      ? inlineHtmlById[htmlSource.stimulusId]
      : undefined;

    let targetRevision = expectedRevision;
    const seq = ++requestSeq.current;
    busyRef.current = true;
    setSaving(true);
    setNotice((current) => (current?.kind === 'restored' ? null : current));

    try {
      if (targetRevision === 0 && pendingHtml !== undefined) {
        const { stimulus: _deferred, ...initialProtocol } = checked.protocol;
        const initialBody = canonical(initialProtocol) + 0;
        if (attempt.current?.body !== initialBody) {
          attempt.current = { key: crypto.randomUUID(), body: initialBody, protocol: initialProtocol, editSeq: editSeqAtStart };
        } else {
          attempt.current = { ...attempt.current, protocol: initialProtocol, editSeq: editSeqAtStart };
        }
        const reply = await port.saveRevision({
          studyId,
          projectId,
          expectedRevision: 0,
          protocol: initialProtocol,
          idempotencyKey: attempt.current.key,
        });
        if (requestSeq.current !== seq) return;
        if (reply.status !== 'saved') {
          if (reply.status === 'stale') {
            setNotice({ kind: 'stale', current: reply.current, people: reply.people });
          } else {
            if (reply.status === 'key-reused') attempt.current = null;
            setNotice({ kind: 'reply', status: reply.status });
          }
          return;
        }
        attempt.current = null;
        clearDraft(storage, draftKey);
        restoredFor.current = `${person.id}:${studyId}:${reply.revision}`;
        const initialRevision: StudyRevision = {
          studyId,
          revision: reply.revision,
          createdAt: Date.now(),
          createdBy: { by: person.id },
          protocol: initialProtocol,
        };
        setBase({ number: reply.revision, protocol: initialProtocol, revision: initialRevision, by: nameOf(person) });
        // Defer `refresh` until the prototype is attached (or the draft is discarded): in `NewStudy`
        // (`src/components/shell/NewStudy.tsx`), `refresh` navigates to `/studies/[id]/protocol`, which
        // would unmount this page mid-save and drop `inlineHtmlById` before retry or attach completes.
        pendingCreatedRefresh.current = true;
        targetRevision = reply.revision;
      }

      let protocolToSave = checked.protocol;
      if (pendingHtml !== undefined && htmlSource && checked.protocol.stimulus) {
        const uploaded = await uploadAndRememberStimulus(studyId, pendingHtml);
        if (requestSeq.current !== seq) return;
        if (uploaded.status !== 'stored') {
          setNotice({ kind: 'upload', status: uploaded.status });
          return;
        }
        protocolToSave = {
          ...checked.protocol,
          stimulus: {
            ...checked.protocol.stimulus,
            source: htmlSourceAfterUpload(htmlSource, uploaded),
          },
        };
        setDraft((current) => {
          if (draftEditSeq.current === editSeqAtStart) return protocolToSave;
          if (current.stimulus?.source.kind === 'html' && current.stimulus.source.stimulusId === htmlSource.stimulusId) {
            return {
              ...current,
              stimulus: {
                ...current.stimulus,
                source: htmlSourceAfterUpload(current.stimulus.source, uploaded),
              },
            };
          }
          return current;
        });
      }

      const body = canonical(protocolToSave) + targetRevision;
      if (attempt.current?.body !== body) {
        attempt.current = { key: crypto.randomUUID(), body, protocol: protocolToSave, editSeq: editSeqAtStart };
      } else {
        attempt.current = { ...attempt.current, protocol: protocolToSave, editSeq: editSeqAtStart };
      }
      const reply = await port.saveRevision(targetRevision === 0
        ? { studyId, projectId, expectedRevision: 0, protocol: protocolToSave, idempotencyKey: attempt.current.key }
        : { studyId, expectedRevision: targetRevision, protocol: protocolToSave, idempotencyKey: attempt.current.key });
      if (requestSeq.current !== seq) return;
      if (reply.status === 'saved') {
        attempt.current = null;
        savedAs(reply.revision, protocolToSave, targetRevision, editSeqAtStart);
      } else if (reply.status === 'stale') {
        setNotice({ kind: 'stale', current: reply.current, people: reply.people });
      } else {
        if (reply.status === 'key-reused') attempt.current = null;
        setNotice({ kind: 'reply', status: reply.status });
      }
    } finally {
      if (requestSeq.current === seq) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  };

  const check = async () => {
    if (busyRef.current) return;
    const seq = ++requestSeq.current;
    const editSeqAtStart = draftEditSeq.current;
    const attempted = attempt.current;
    busyRef.current = true;
    setChecking(true);
    try {
      const reply = await port.readStudy({ studyId });
      if (requestSeq.current !== seq) return;
      if (reply.status !== 'found') {
        setNotice({ kind: 'reply', status: 'unavailable' });
        return;
      }
      const { current, people } = reply;
      if (current.revision === base.number) {
        setNotice({ kind: 'not-saved' });
        return;
      }
      if (attempted && canonical(current.protocol) === canonical(attempted.protocol)) {
        attempt.current = null;
        savedAs(current.revision, attempted.protocol, undefined, attempted.editSeq);
        return;
      }
      const checked = validateProtocol(draftRef.current);
      if (!attempted && checked.ok && canonical(current.protocol) === canonical(checked.protocol)) {
        savedAs(current.revision, checked.protocol, undefined, editSeqAtStart);
      } else {
        setNotice({ kind: 'stale', current, people });
      }
    } finally {
      if (requestSeq.current === seq) {
        busyRef.current = false;
        setChecking(false);
      }
    }
  };

  const takeSaved = (current: StudyRevision, people: Person[]) => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attempt.current = null;
    setDraftResetEpoch((n) => n + 1);
    if (current.protocol.stimulus?.source.kind === 'html') {
      storedStimulusIds.current.add(current.protocol.stimulus.source.stimulusId);
    }
    pendingCreatedRefresh.current = false;
    clearDraft(storage, draftKey);
    restoredFor.current = `${person.id}:${studyId}:${current.revision}`;
    setBase({ number: current.revision, protocol: current.protocol, revision: current, by: savedBy(current.createdBy, people) });
    setDraft(current.protocol);
    setNotice(null);
    setKept(null);
    documentState.setActive(null);
    setSavedMessage(S.save.usingSaved(current.revision));
    refresh?.();
  };

  const tryIt = () => {
    const checked = validateBrowserDraft(draft);
    if (!checked.ok) setNotice({ kind: 'refused', problems: checked.problems });
    else setPractice(checked.protocol);
  };

  const viewingEarlier = viewing !== null && viewing !== base.number;
  const shownGround = studyGround(
    studyId,
    canEdit && !viewingEarlier ? (practice ?? draft).ground : base.protocol.ground,
  );

  const expected = notice?.kind === 'stale' ? notice.current.revision : base.number;
  const { by } = base;
  const showActionBar = canEdit && (base.number === 0 || dirty || saving || savedMessage !== null);
  const status = !dirty
    ? null
    : kept === true
      ? S.status.keptInTab
      : kept === false
        ? S.status.notKept
        : S.status.unsaved;

  return (
    <StudyFrame
      {...frame}
      unsaved={frame.unsaved && base.number === 0}
      ground={shownGround}
      actions={canEdit && !viewingEarlier && !practice ? (
        <Button ref={tryButtonRef} onClick={tryIt}>{S.actions.tryIt}</Button>
      ) : undefined}
    >
      {viewingEarlier ? (
        <VersionView
          port={port}
          studyId={studyId}
          number={viewing}
          current={base.number}
          personId={person.id}
          versionHref={versionHref}
        />
      ) : practice ? (
        <PracticeInterview
          studyId={studyId}
          protocol={practice}
          requestTurn={requestTurn}
          requestSpeech={requestSpeech}
          stimulusHtml={
            practice.stimulus?.source.kind === 'html'
              ? inlineHtmlById[practice.stimulus.source.stimulusId] ?? null
              : null
          }
          readStimulus={readStimulus}
          onBack={() => {
            focusTry('try');
            setPractice(null);
          }}
        />
      ) : (
        <div>
          {notice?.kind === 'stale' ? (
            <p className="font-sans text-meta text-ink-700">{S.version.startedFrom(base.number)}</p>
          ) : base.revision && by !== null ? (
            <VersionLine version={base.number} by={by} at={base.revision.createdAt} />
          ) : base.revision ? (
            <p className="font-sans text-meta text-ink-500">{S.versions.row(base.number)}</p>
          ) : !frame.unsaved ? (
            <p className="font-sans text-meta text-ink-500">{S.version.notSaved}</p>
          ) : null}

          {notice ? (
            <div ref={noticeRef} tabIndex={-1} className="mt-6">
              <PlaceNotice
                notice={notice}
                draft={draft}
                personId={person.id}
                onShow={(problem) => showProblem(problem, documentState)}
                onDiscard={discard}
                onCheck={() => void check()}
                onRetry={() => void save(expected)}
                onUseSaved={takeSaved}
                onSaveMine={() => void save(expected)}
                saving={saving}
                checking={checking}
              />
            </div>
          ) : null}

          <div className="mt-8 space-y-10">
            <ProtocolDocument
              studyId={studyId}
              studyStored={base.number > 0}
              draftResetEpoch={draftResetEpoch}
              draft={draft}
              change={change}
              canEdit={canEdit}
              personId={person.id}
              state={documentState}
              uploadStimulus={uploadAndRememberStimulus}
              onInlineHtml={(id, html) => setInlineHtmlById((prev) => ({ ...prev, [id]: html }))}
              offers={canEdit ? {
                used: usedOffers,
                onUsed: (offer) => {
                  const used = [...usedOffers, offer];
                  setUsedOffers(used);
                  writeUsedOffers(person.id, studyId, used);
                },
              } : undefined}
            />
            <VersionsSection port={port} studyId={studyId} current={base.number} versionHref={versionHref} />
          </div>

          {showActionBar ? (
            <ActionBar className="mt-12" status={status} outcome={savedMessage}>
              {dirty && !saving && !checking && notice?.kind !== 'stale' ? (
                <Button variant="text" onClick={discard}>{S.actions.discardChanges}</Button>
              ) : null}
              {/* During a conflict the choice is in the notice above; a second Save here would skip it. */}
              {notice?.kind === 'stale' ? null : (
                <Button variant="primary" disabled={!dirty || checking} pending={saving && S.actions.saving} onClick={() => void save(base.number)}>
                  {S.actions.save}
                </Button>
              )}
            </ActionBar>
          ) : null}
        </div>
      )}
    </StudyFrame>
  );
}

function PlaceNotice({ notice, draft, personId, onShow, onDiscard, onCheck, onRetry, onUseSaved, onSaveMine, saving, checking }: {
  notice: NoticeState;
  draft: Protocol;
  personId: string;
  onShow: (problem: ProtocolProblem) => void;
  onDiscard: () => void;
  onCheck: () => void;
  onRetry: () => void;
  onUseSaved: (current: StudyRevision, people: Person[]) => void;
  onSaveMine: () => void;
  saving: boolean;
  checking: boolean;
}) {
  switch (notice.kind) {
    case 'restored':
      return (
        <Notice actions={<Button variant="text" disabled={saving || checking} onClick={onDiscard}>{S.actions.discard}</Button>}>
          <p>{S.save.restored(when(notice.at))}</p>
        </Notice>
      );
    case 'refused':
      return (
        // Neutral: the draft is kept and nothing failed; the save waits on the words (SYSTEM.md, Notice).
        <Notice actions={<Button variant="text" onClick={() => onShow(notice.problems[0])}>{S.actions.showMe}</Button>}>
          <p>{refusalWords(notice.problems)}</p>
        </Notice>
      );
    case 'not-saved':
      return <Notice><p>{S.save.notSavedAfterCheck}</p></Notice>;
    case 'upload': {
      const action = notice.status === 'unavailable' || notice.status === 'signed-out'
        ? <Button variant="text" disabled={checking} pending={saving && S.actions.saving} onClick={onRetry}>{S.actions.tryAgain}</Button>
        : undefined;
      return <Notice tone="error" actions={action}><p>{stimulusUploadErrorWords(notice.status)}</p></Notice>;
    }
    case 'reply': {
      const words = {
        'key-reused': S.save.unavailable,
        forbidden: S.save.forbidden,
        'not-found': S.save.notFound,
        held: S.save.held,
        unavailable: S.save.unavailable,
        invalid: S.save.invalid,
        ambiguous: S.save.ambiguous,
      }[notice.status];
      const action = notice.status === 'ambiguous'
        ? <Button variant="text" disabled={saving} pending={checking} onClick={onCheck}>{S.actions.check}</Button>
        : notice.status === 'unavailable' || notice.status === 'key-reused'
          ? <Button variant="text" disabled={checking} pending={saving && S.actions.saving} onClick={onRetry}>{S.actions.tryAgain}</Button>
          : undefined;
      return <Notice tone="error" actions={action}><p>{words}</p></Notice>;
    }
    case 'stale': {
      const { current, people } = notice;
      const self = current.createdBy !== 'upgrade' && current.createdBy.by === personId;
      const by = savedBy(current.createdBy, people);
      return (
        <SavedElsewhere
          current={current}
          by={by === 'upgrade' ? null : by}
          self={self}
          draft={draft}
          onUseSaved={() => onUseSaved(current, people)}
          onSaveMine={onSaveMine}
          saving={saving || checking}
        />
      );
    }
  }
}
