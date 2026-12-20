'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useProvidedPorts } from '@/components/shell/ports';
import {
  ActionBar,
  Announcer,
  Button,
  Notice,
  QUIET_LINK,
  StudyFrame,
  studyGround,
  useFocusNext,
  type StudyFrameProps,
} from '@/components/ui';
import { isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import type { Person } from '@/lib/people/types';
import {
  applyInterviewProtocol,
  canonicalInterviewProtocolJson,
  extractInterviewProtocol,
  sameInterviewProtocol,
  type InterviewProtocolSlice,
} from '@/lib/protocol/slices';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { validateProtocol, type ProtocolProblem } from '@/lib/protocol/validate';
import { fetchProviderCatalog, type ProviderCatalog } from '@/lib/providers/catalogTypes';
import { isSafeExternalStimulusUrl } from '@/lib/stimulus/bridge';
import { liveResearcherPorts } from '@/services/researcherRpc';
import {
  clearDraft,
  clearSavedTabDrafts,
  readDraft,
  readLatestTabDraft,
  readUsedOffers,
  tabStorage,
  writeDraft,
  writeUsedOffers,
  type DraftKey,
  type SentenceOffer,
} from './draftStore';
import { PracticeInterview } from './PracticeInterview';
import { requestPracticeSpeech, requestPracticeTurn, type RequestPracticeSpeech, type RequestPracticeTurn } from './practiceApi';
import { ProtocolDocument, useDocumentState, type DocumentState, type StageId } from './ProtocolDocument';
import { FramingContext, type Change } from './sections';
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
import { savedBy } from './versions/people';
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
  /** The shell's, called after a save. */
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
  /** Optional provider `/models` catalog loader; defaults to `fetchProviderCatalog` in a live workspace only. */
  loadCatalog?: () => Promise<ProviderCatalog | null>;
  /** This tab's storage for the draft; sessionStorage when omitted. Two tabs never share it. */
  drafts?: Storage | null;
}

/** The place's heading, for the study frame: "Interview protocol", or "Interview protocol, version 3" for an earlier version. */
export function protocolHeading(viewing: number | null | undefined, current: number): string {
  return viewing && viewing !== current ? S.versions.heading(viewing) : S.heading;
}

type SaveFailureStatus = Exclude<SaveReply['status'], 'saved' | 'stale'>;

type NoticeState =
  | { kind: 'restored'; at: number }
  | { kind: 'refused'; problems: ProtocolProblem[] }
  | { kind: 'reply'; status: SaveFailureStatus }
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

function sameEditableDraft(a: Protocol, b: Protocol, sliceOnly: boolean): boolean {
  if (!sliceOnly) return canonical(a) === canonical(b);
  const left = canonicalInterviewProtocolJson(extractInterviewProtocol(a));
  const right = canonicalInterviewProtocolJson(extractInterviewProtocol(b));
  if (left !== null && right !== null) return left === right;
  return canonical(extractInterviewProtocol(a)) === canonical(extractInterviewProtocol(b));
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
  return (
    row?.querySelector<HTMLElement>('[data-focus="field"] input, [data-focus="field"] textarea, [data-focus="field"] select')
    ?? row?.querySelector<HTMLElement>('button')
    ?? row?.querySelector<HTMLElement>('[data-focus="row"]')
    ?? null
  );
}

function findFieldTarget(id: string): HTMLElement | null {
  if (id === 'interviewer-model') {
    return (
      document.getElementById('interviewer-model-id')
      ?? document.getElementById('interviewer-model')
      ?? document.getElementById('interviewer-heading')
    );
  }
  if (id === 'interviewer-effort') {
    return document.getElementById('interviewer-effort') ?? document.getElementById('interviewer-heading');
  }
  return document.getElementById(id);
}

type ProblemDestination = {
  stage?: StageId;
  target: { list: string; index: number } | { field: string };
};

/** Where a validation problem lives across the 5 progressive stages. */
function problemTarget(problem: ProtocolProblem, languageCount: number): ProblemDestination | null {
  if (!('path' in problem)) {
    if (problem.kind === 'no-languages') {
      return {
        stage: 'consent',
        target: languageCount > 0 ? { list: 'languages', index: 0 } : { field: 'language-to-add' },
      };
    }
    return null;
  }
  const [head, second, third] = problem.path;
  if (head === 'guide' && typeof second === 'number') return { stage: 'guide', target: { list: 'guide', index: second } };
  if (head === 'stimulus') {
    if (second === 'title') return { stage: 'stimulus', target: { field: 'stimulus-title' } };
    if (second === 'task') return { stage: 'stimulus', target: { field: 'stimulus-task' } };
    if (second === 'source') {
      return { stage: 'stimulus', target: { field: third === 'url' ? 'stimulus-url' : 'stimulus-file' } };
    }
    return { stage: 'stimulus', target: { field: 'stimulus-heading' } };
  }
  if (head === 'instructions' && typeof second === 'number') {
    return { stage: 'interviewer', target: { list: 'instructions', index: second } };
  }
  if (head === 'models') {
    return {
      stage: 'interviewer',
      target: { field: third === 'effort' ? 'interviewer-effort' : 'interviewer-model' },
    };
  }
  if (head === 'conversationReasoning') {
    return { stage: 'interviewer', target: { field: 'interviewer-effort' } };
  }
  if (head === 'languages') {
    return {
      stage: 'consent',
      target: languageCount > 0 && typeof second === 'number' ? { list: 'languages', index: second } : { field: 'language-to-add' },
    };
  }
  if (head === 'consent' && second === 'blocks' && typeof third === 'number') {
    return { stage: 'consent', target: { list: 'consent', index: third } };
  }
  if (head === 'consent' && second === 'label') return { stage: 'consent', target: { field: 'consent-label' } };
  if (head === 'consent' && second === 'acceptLabel') return { stage: 'consent', target: { field: 'consent-accept' } };
  if (head === 'thankYou') return { stage: 'consent', target: { field: 'thank-you-text' } };
  if (head === 'researcherContact') return { stage: 'consent', target: { field: 'researcher-contact' } };
  if (head === 'voice' || head === 'interviewerVoice' || head === 'unfinished') {
    return { stage: 'voice', target: { field: 'voice-heading' } };
  }
  if (head === 'name' || head === 'researchQuestion' || head === 'description' || head === 'topicAreas') {
    return { target: { field: 'edit-study-framing' } };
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
 * The Interview protocol place: guide-first progressive single-sheet authoring
 * over `Stage` and `port.saveInterviewProtocol`, with live editorial protocol
 * and participant-page previews, rehearsal via `Try interview`, and standalone
 * `.md` protocol download.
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
  loadCatalog,
  drafts,
}: ProtocolPlaceProps) {
  const { studyId, role } = frame;
  const canEdit = role !== 'read';
  const providedPorts = useProvidedPorts();
  const headerTryRef = useRef<HTMLButtonElement>(null);
  const stageTryRef = useRef<HTMLButtonElement>(null);
  const focusTarget = useFocusNext<{ kind: 'field'; id: string } | { kind: 'list'; list: string; index: number }>((target) =>
    target.kind === 'field' ? findFieldTarget(target.id) : findListEditor(target.list, target.index),
  );
  const focusTry = useFocusNext<'header' | 'stage'>((origin) =>
    origin === 'stage' ? (stageTryRef.current ?? headerTryRef.current) : headerTryRef.current,
  );
  const tryOriginRef = useRef<'header' | 'stage'>('header');
  const [storage] = useState(() => (drafts === undefined ? tabStorage() : drafts));
  const [base, setBase] = useState<{ number: number; protocol: Protocol }>(() =>
    start.status === 'found'
      ? { number: start.current.revision, protocol: start.current.protocol }
      : { number: 0, protocol: start.protocol });
  const latestServerProtocolRef = useRef<Protocol | null>(start.status === 'found' ? start.current.protocol : null);
  const latestServerRevisionRef = useRef<number>(start.status === 'found' ? start.current.revision : 0);
  const [draft, setDraft] = useState<Protocol>(base.protocol);
  const draftRef = useRef(draft);
  const draftEditSeq = useRef(0);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const documentState = useDocumentState(base.protocol);
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null);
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

  // Fetch official provider `/models` capabilities only in a live workspace (or when an explicit `loadCatalog` is passed),
  // skipping `/dev/shell`, `/dev/protocol`, and memory-port tests so no background network chatter occurs.
  useEffect(() => {
    if (!canEdit || viewing !== null) return;
    const loader =
      loadCatalog
      ?? (providedPorts === null && port === liveResearcherPorts.protocol
        ? fetchProviderCatalog
        : null);
    if (!loader) return;
    let active = true;
    void loader()
      .then((loaded) => {
        if (active && loaded) setCatalog(loaded);
      })
      .catch(() => {
        // Static SDK_PROVIDER_EFFORTS fallback remains active.
      });
    return () => {
      active = false;
    };
  }, [canEdit, loadCatalog, port, providedPorts, viewing]);

  const uploadAndRememberStimulus = useCallback<UploadStudyStimulus>(async (targetStudyId, html) => {
    const reply = await uploadStimulus(targetStudyId, html);
    if (reply.status === 'stored') {
      storedStimulusIds.current.add(reply.stimulusId);
      setInlineHtmlById((prev) => (prev[reply.stimulusId] === html ? prev : { ...prev, [reply.stimulusId]: html }));
    }
    return reply;
  }, [uploadStimulus]);
  const attempt = useRef<{
    key: string;
    body: string;
    protocol: Protocol;
    interviewSlice: InterviewProtocolSlice;
    editSeq: number;
  } | null>(null);
  const busyRef = useRef(false);
  const requestSeq = useRef(0);
  const pendingCreatedRefresh = useRef(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  const restoredFor = useRef<string | null>(null);
  const skipNextPersistClearRef = useRef(false);

  const studyStored = base.number > 0;
  const draftKey = useMemo<DraftKey>(() => ({ personId: person.id, studyId, startingVersion: base.number }), [person.id, studyId, base.number]);
  const baseSlice = useMemo(
    () => (studyStored ? extractInterviewProtocol(base.protocol) : undefined),
    [base.protocol, studyStored],
  );
  const dirty = !sameEditableDraft(draft, base.protocol, studyStored);

  // Restore this person's interview-protocol draft in this tab once the role is known to edit,
  // rebasing seamlessly when an orthogonal slice (Overview framing or Analysis protocol) bumped the revision.
  useEffect(() => {
    if (!canEdit) return;
    const name = `${draftKey.personId}:${draftKey.studyId}:${draftKey.startingVersion}`;
    if (restoredFor.current === name) return;
    restoredFor.current = name;
    setUsedOffers(readUsedOffers(person.id, studyId));
    const exact = readDraft(storage, draftKey);
    if (exact) {
      const restored = studyStored
        ? applyInterviewProtocol(base.protocol, extractInterviewProtocol(exact.protocol))
        : exact.protocol;
      if (!sameEditableDraft(restored, base.protocol, studyStored)) {
        skipNextPersistClearRef.current = true;
        setDraft(restored);
        setKept(true);
        setNotice({ kind: 'restored', at: exact.at });
      }
      return;
    }

    if (!studyStored) return;
    const prior = readLatestTabDraft(storage, person.id, studyId);
    if (!prior || prior.startingVersion === base.number || !prior.baseSlice) return;

    const currentSlice = extractInterviewProtocol(base.protocol);
    const rebased = applyInterviewProtocol(base.protocol, extractInterviewProtocol(prior.protocol));
    if (sameInterviewProtocol(prior.baseSlice, currentSlice)) {
      clearSavedTabDrafts(storage, person.id, studyId);
      if (!sameEditableDraft(rebased, base.protocol, true)) {
        skipNextPersistClearRef.current = true;
        const storedOk = writeDraft(storage, draftKey, rebased, prior.at, currentSlice);
        setDraft(rebased);
        setKept(storedOk);
        setNotice({ kind: 'restored', at: prior.at });
      }
      return;
    }

    // The interview slice itself changed while away: keep the draft against its original baseSlice so Save surfaces the diff.
    const pinnedBaseProtocol = applyInterviewProtocol(base.protocol, prior.baseSlice);
    if (!sameEditableDraft(rebased, pinnedBaseProtocol, true)) {
      restoredFor.current = `${person.id}:${studyId}:${prior.startingVersion}`;
      skipNextPersistClearRef.current = true;
      setBase({ number: prior.startingVersion, protocol: pinnedBaseProtocol });
      setDraft(rebased);
      setKept(true);
      setNotice({ kind: 'restored', at: prior.at });
    } else {
      clearSavedTabDrafts(storage, person.id, studyId);
    }
  }, [canEdit, draftKey, base.number, base.protocol, person.id, studyId, storage, studyStored]);

  // If StudyProvider finishes an async refresh from another place (e.g. Overview framing save) while mounted,
  // rebase non-conflicting non-interview fields onto the new revision without losing edits.
  useEffect(() => {
    if (start.status !== 'found') return;
    latestServerProtocolRef.current = start.current.protocol;
    latestServerRevisionRef.current = start.current.revision;
    if (busyRef.current || base.number <= 0 || start.current.revision <= base.number) return;
    const incomingSlice = extractInterviewProtocol(start.current.protocol);
    if (!sameInterviewProtocol(incomingSlice, extractInterviewProtocol(base.protocol))) return;
    const rebased = applyInterviewProtocol(start.current.protocol, extractInterviewProtocol(draftRef.current));
    const nextTag = `${person.id}:${studyId}:${start.current.revision}`;
    restoredFor.current = nextTag;
    setBase({ number: start.current.revision, protocol: start.current.protocol });
    setDraft(rebased);
    if (canEdit) {
      if (!sameEditableDraft(rebased, start.current.protocol, true)) {
        setKept(
          writeDraft(
            storage,
            { personId: person.id, studyId, startingVersion: start.current.revision },
            rebased,
            Date.now(),
            incomingSlice,
          ),
        );
      } else {
        clearSavedTabDrafts(storage, person.id, studyId);
        setKept(null);
      }
    }
  }, [base.number, base.protocol, canEdit, person.id, start, storage, studyId]);

  // Keep the draft while it differs from the version it started from. It is promised only once written.
  useEffect(() => {
    const tag = `${draftKey.personId}:${draftKey.studyId}:${draftKey.startingVersion}`;
    if (!canEdit || restoredFor.current !== tag) return;
    if (skipNextPersistClearRef.current && !dirty) {
      skipNextPersistClearRef.current = false;
      return;
    }
    skipNextPersistClearRef.current = false;
    if (dirty) setKept(writeDraft(storage, draftKey, draft, Date.now(), baseSlice));
    else { clearDraft(storage, draftKey); setKept(null); }
  }, [baseSlice, canEdit, dirty, draft, draftKey, storage]);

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
    const found = problemTarget(problem, draft.languages.length);
    if (!found) return;
    if (found.stage && state.openStage !== found.stage) {
      state.setOpenStage(found.stage);
      willRender = true;
    }
    const { target } = found;
    if ('list' in target) {
      if (willRender) focusTarget({ kind: 'list', list: target.list, index: target.index });
      else findListEditor(target.list, target.index)?.focus();
    } else if (willRender) {
      focusTarget({ kind: 'field', id: target.field });
    } else {
      findFieldTarget(target.field)?.focus();
    }
  };

  const discard = () => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attempt.current = null;
    setDraftResetEpoch((n) => n + 1);
    clearDraft(storage, draftKey);
    if (studyStored) clearSavedTabDrafts(storage, person.id, studyId);
    const serverProtocol = studyStored && latestServerRevisionRef.current > base.number && latestServerProtocolRef.current
      ? latestServerProtocolRef.current
      : base.protocol;
    const serverRevision = studyStored && latestServerRevisionRef.current > base.number
      ? latestServerRevisionRef.current
      : base.number;
    restoredFor.current = `${person.id}:${studyId}:${serverRevision}`;
    if (serverRevision !== base.number) {
      setBase({ number: serverRevision, protocol: serverProtocol });
    }
    setDraft(serverProtocol);
    setNotice(null);
    setKept(null);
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
    latestServerProtocolRef.current = protocol;
    latestServerRevisionRef.current = number;
    clearDraft(storage, draftKey);
    clearSavedTabDrafts(storage, person.id, studyId);
    if (alsoClearStartingVersion !== undefined && alsoClearStartingVersion !== draftKey.startingVersion) {
      clearDraft(storage, { personId: person.id, studyId, startingVersion: alsoClearStartingVersion });
    }
    restoredFor.current = `${person.id}:${studyId}:${number}`;
    const editedInFlight = preserveDraftIfEditedAfter !== undefined && draftEditSeq.current !== preserveDraftIfEditedAfter;
    setBase({ number, protocol });
    setNotice(null);
    if (editedInFlight) {
      const rebasedDraft = applyInterviewProtocol(protocol, extractInterviewProtocol(draftRef.current));
      setDraft(rebasedDraft);
      if (!sameEditableDraft(rebasedDraft, protocol, true)) {
        setKept(
          writeDraft(
            storage,
            { personId: person.id, studyId, startingVersion: number },
            rebasedDraft,
            Date.now(),
            extractInterviewProtocol(protocol),
          ),
        );
      } else {
        setKept(null);
      }
    } else {
      setDraft(protocol);
      setKept(null);
      documentState.setOpenStage(null);
      setSavedMessage(S.save.saved(number));
    }
    refresh?.();
  };

  const save = async (staleBaseProtocol?: Protocol) => {
    if (busyRef.current) return;
    const editSeqAtStart = draftEditSeq.current;
    const effectiveBaseProtocol = staleBaseProtocol ?? base.protocol;
    const candidate = base.number > 0
      ? applyInterviewProtocol(effectiveBaseProtocol, extractInterviewProtocol(draftRef.current))
      : draftRef.current;
    const checked = validateBrowserDraft(candidate);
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

    let currentRevisionNumber = base.number;
    let currentBaseProtocol = effectiveBaseProtocol;
    const seq = ++requestSeq.current;
    busyRef.current = true;
    setSaving(true);
    setNotice((current) => (current?.kind === 'restored' ? null : current));

    try {
      if (currentRevisionNumber === 0 && pendingHtml !== undefined) {
        const { stimulus: _deferred, ...initialProtocol } = checked.protocol;
        const initialSlice = extractInterviewProtocol(initialProtocol);
        const initialBody = `create:${canonical(initialProtocol)}`;
        if (attempt.current?.body !== initialBody) {
          attempt.current = {
            key: crypto.randomUUID(),
            body: initialBody,
            protocol: initialProtocol,
            interviewSlice: initialSlice,
            editSeq: editSeqAtStart,
          };
        } else {
          attempt.current = {
            ...attempt.current,
            protocol: initialProtocol,
            interviewSlice: initialSlice,
            editSeq: editSeqAtStart,
          };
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
        latestServerProtocolRef.current = initialProtocol;
        latestServerRevisionRef.current = reply.revision;
        setBase({ number: reply.revision, protocol: initialProtocol });
        pendingCreatedRefresh.current = true;
        currentRevisionNumber = reply.revision;
        currentBaseProtocol = initialProtocol;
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

      const interviewSlice = extractInterviewProtocol(protocolToSave);

      if (currentRevisionNumber === 0) {
        const body = `create:${canonical(protocolToSave)}`;
        if (attempt.current?.body !== body) {
          attempt.current = {
            key: crypto.randomUUID(),
            body,
            protocol: protocolToSave,
            interviewSlice,
            editSeq: editSeqAtStart,
          };
        } else {
          attempt.current = {
            ...attempt.current,
            protocol: protocolToSave,
            interviewSlice,
            editSeq: editSeqAtStart,
          };
        }
        const reply = await port.saveRevision({
          studyId,
          projectId,
          expectedRevision: 0,
          protocol: protocolToSave,
          idempotencyKey: attempt.current.key,
        });
        if (requestSeq.current !== seq) return;
        if (reply.status === 'saved') {
          attempt.current = null;
          savedAs(reply.revision, protocolToSave, 0, editSeqAtStart);
        } else if (reply.status === 'stale') {
          setNotice({ kind: 'stale', current: reply.current, people: reply.people });
        } else {
          if (reply.status === 'key-reused') attempt.current = null;
          setNotice({ kind: 'reply', status: reply.status });
        }
        return;
      }

      const baseSlice = extractInterviewProtocol(currentBaseProtocol);
      const body = `interview:${canonical(baseSlice)}:${canonical(interviewSlice)}`;
      if (attempt.current?.body !== body) {
        attempt.current = {
          key: crypto.randomUUID(),
          body,
          protocol: protocolToSave,
          interviewSlice,
          editSeq: editSeqAtStart,
        };
      } else {
        attempt.current = {
          ...attempt.current,
          protocol: protocolToSave,
          interviewSlice,
          editSeq: editSeqAtStart,
        };
      }
      const reply = await port.saveInterviewProtocol({
        studyId,
        base: baseSlice,
        interview: interviewSlice,
        idempotencyKey: attempt.current.key,
      });
      if (requestSeq.current !== seq) return;
      if (reply.status === 'saved') {
        attempt.current = null;
        const committedRevision = reply.current.revision === reply.revision ? reply.current : undefined;
        const committedProtocol = committedRevision
          ? committedRevision.protocol
          : applyInterviewProtocol(reply.current.protocol, interviewSlice);
        savedAs(
          reply.revision,
          committedProtocol,
          currentRevisionNumber,
          editSeqAtStart,
        );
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
      latestServerProtocolRef.current = current.protocol;
      latestServerRevisionRef.current = current.revision;
      if (current.revision === base.number) {
        setNotice({ kind: 'not-saved' });
        return;
      }
      const currentSlice = extractInterviewProtocol(current.protocol);
      if (attempted && sameInterviewProtocol(currentSlice, attempted.interviewSlice)) {
        attempt.current = null;
        savedAs(current.revision, current.protocol, undefined, attempted.editSeq);
        return;
      }
      const candidate = base.number > 0
        ? applyInterviewProtocol(base.protocol, extractInterviewProtocol(draftRef.current))
        : draftRef.current;
      const checked = validateProtocol(candidate);
      if (!attempted && checked.ok && sameInterviewProtocol(currentSlice, extractInterviewProtocol(checked.protocol))) {
        savedAs(current.revision, current.protocol, undefined, editSeqAtStart);
        return;
      }
      if (base.number > 0 && sameInterviewProtocol(currentSlice, extractInterviewProtocol(base.protocol))) {
        // Another slice (framing or analysis) advanced the revision without touching the interview protocol.
        const rebased = applyInterviewProtocol(current.protocol, extractInterviewProtocol(draftRef.current));
        clearDraft(storage, draftKey);
        clearSavedTabDrafts(storage, person.id, studyId);
        restoredFor.current = `${person.id}:${studyId}:${current.revision}`;
        setBase({
          number: current.revision,
          protocol: current.protocol,
        });
        setDraft(rebased);
        if (!sameEditableDraft(rebased, current.protocol, true)) {
          setKept(
            writeDraft(
              storage,
              { personId: person.id, studyId, startingVersion: current.revision },
              rebased,
              Date.now(),
              currentSlice,
            ),
          );
        } else {
          setKept(null);
        }
        setNotice({ kind: 'not-saved' });
        return;
      }
      setNotice({ kind: 'stale', current, people });
    } finally {
      if (requestSeq.current === seq) {
        busyRef.current = false;
        setChecking(false);
      }
    }
  };

  const takeSaved = (current: StudyRevision) => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attempt.current = null;
    setDraftResetEpoch((n) => n + 1);
    if (current.protocol.stimulus?.source.kind === 'html') {
      storedStimulusIds.current.add(current.protocol.stimulus.source.stimulusId);
    }
    pendingCreatedRefresh.current = false;
    latestServerProtocolRef.current = current.protocol;
    latestServerRevisionRef.current = current.revision;
    clearDraft(storage, draftKey);
    clearSavedTabDrafts(storage, person.id, studyId);
    restoredFor.current = `${person.id}:${studyId}:${current.revision}`;
    setBase({ number: current.revision, protocol: current.protocol });
    setDraft(current.protocol);
    setNotice(null);
    setKept(null);
    documentState.setOpenStage(null);
    setSavedMessage(S.save.usingSaved(current.revision));
    refresh?.();
  };

  const tryIt = (origin: 'header' | 'stage') => {
    tryOriginRef.current = origin;
    const candidate = studyStored
      ? applyInterviewProtocol(base.protocol, extractInterviewProtocol(draft))
      : draft;
    const checked = validateBrowserDraft(candidate);
    if (!checked.ok) setNotice({ kind: 'refused', problems: checked.problems });
    else setPractice(checked.protocol);
  };

  const viewingEarlier = viewing !== null && viewing !== base.number;
  const shownGround = studyGround(studyId, base.protocol.ground ?? frame.ground);

  const staleBase = notice?.kind === 'stale' ? notice.current.protocol : undefined;
  const showActionBar = canEdit && (base.number === 0 || dirty || saving || savedMessage !== null);
  const status = !dirty
    ? null
    : kept === true
      ? S.status.keptInTab
      : kept === false
        ? S.status.notKept
        : S.status.unsaved;

  const downloadHref = viewingEarlier
    ? `/api/export/studies/${studyId}?format=interview-protocol&version=${viewing}`
    : `/api/export/studies/${studyId}?format=interview-protocol`;

  const headerActions = !practice && (studyStored || (canEdit && !viewingEarlier)) ? (
    <>
      {studyStored ? (
        <a href={downloadHref} download className={QUIET_LINK}>
          {S.actions.downloadMarkdown}
        </a>
      ) : null}
      {canEdit && !viewingEarlier ? (
        <Button ref={headerTryRef} onClick={() => tryIt('header')}>
          {S.actions.tryIt}
        </Button>
      ) : null}
    </>
  ) : undefined;

  return (
    <StudyFrame
      {...frame}
      unsaved={frame.unsaved && base.number === 0}
      ground={shownGround}
      actions={headerActions}
    >
      {viewingEarlier ? (
        <VersionView
          port={port}
          studyId={studyId}
          number={viewing}
          current={base.number}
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
            focusTry(tryOriginRef.current);
            setPractice(null);
          }}
        />
      ) : (
        <div>
          <FramingContext
            studyId={studyId}
            studyStored={studyStored}
            draft={draft}
            canEdit={canEdit}
          />

          {notice?.kind === 'stale' ? (
            <p className="mt-4 font-sans text-meta text-ink-700">{S.version.startedFrom(base.number)}</p>
          ) : !studyStored && !frame.unsaved ? (
            <p className="mt-4 font-sans text-meta text-ink-500">{S.version.notSaved}</p>
          ) : null}

          {notice ? (
            <div ref={noticeRef} tabIndex={-1} className="mt-6 max-w-[44rem]">
              <PlaceNotice
                notice={notice}
                draft={draft}
                personId={person.id}
                onShow={(problem) => showProblem(problem, documentState)}
                onDiscard={discard}
                onCheck={() => void check()}
                onRetry={() => void save(staleBase)}
                onUseSaved={takeSaved}
                onSaveMine={() => void save(staleBase)}
                saving={saving}
                checking={checking}
              />
            </div>
          ) : null}

          <div className="mt-10 space-y-10">
            <ProtocolDocument
              studyId={studyId}
              studyStored={studyStored}
              draftResetEpoch={draftResetEpoch}
              draft={draft}
              saved={base.protocol}
              change={change}
              canEdit={canEdit}
              state={documentState}
              catalog={catalog}
              onTry={canEdit ? () => tryIt('stage') : undefined}
              stageTryRef={stageTryRef}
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
                <Button variant="primary" disabled={!dirty || checking} pending={saving && S.actions.saving} onClick={() => void save()}>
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
  onUseSaved: (current: StudyRevision) => void;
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
          onUseSaved={() => onUseSaved(current)}
          onSaveMine={onSaveMine}
          saving={saving || checking}
        />
      );
    }
  }
}
