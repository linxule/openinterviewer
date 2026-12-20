'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { listAllInterviews, personName, withPeople, type StudyFound } from '@/components/interviews/port';
import type { AnalysisPlacePort } from '@/components/studyAnalysis/port';
import {
  ActionBar,
  Announcer,
  Block,
  BlockList as BlockChrome,
  Button,
  Changes,
  ChoiceList,
  Code as CodePart,
  Coordinate,
  Facts,
  Field,
  Label,
  Notice,
  Outcome,
  QUIET_LINK,
  Stage,
  StudyFrame,
  TextLink,
  useAnnounce,
  useFocusNext,
  useOutcome,
  type StudyFrameProps,
} from '@/components/ui';
import { INTERVIEW_LANGUAGES, isInterviewLanguage, languageName } from '@/lib/i18n/languages';
import type { Person } from '@/lib/people/types';
import {
  applyAnalysisProtocol,
  canonicalAnalysisProtocolJson,
  extractAnalysisProtocol,
  sameAnalysisProtocol,
  type AnalysisProtocolSlice,
} from '@/lib/protocol/slices';
import type { Code, ModelChoice, Protocol, StudyRevision } from '@/lib/protocol/types';
import { PROTOCOL_LIMITS, validateProtocol, type ProtocolProblem } from '@/lib/protocol/validate';
import {
  DEFAULT_MODEL_BY_PROVIDER,
  isProviderType,
  PROVIDER_MODELS,
  PROVIDER_OPTIONS,
} from '@/lib/providerRegistry';
import {
  codeMatrix,
  effectivePassages,
  sameModelChoice,
  selectPinnedReading,
  type InterviewPassages,
  type ModelPassage,
  type PersonPassage,
} from '@/lib/reading/passages';
import type { InterviewListItem } from '@/lib/storage/methods';
import type { AIProviderType } from '@/types';
import { S, type AnalysisJob } from './strings';
import {
  TestReadingAside,
  type EnsureSavedForTestResult,
  type LoadedInterviewReadings,
} from './TestReadingAside';

export const ANALYSIS_JOBS: readonly AnalysisJob[] = ['reading', 'crossCase', 'explore'];
export type StageId = 'focus' | 'codebook' | 'models';

export interface AnalysisDraftKey {
  personId: string;
  studyId: string;
  baseRevision: number;
}

export interface StoredAnalysisDraft {
  slice: AnalysisProtocolSlice;
  at: number;
  baseSlice?: AnalysisProtocolSlice;
}

const analysisDraftPrefix = (personId: string, studyId: string): string =>
  `oi:analysis-protocol:${personId}:${studyId}:`;

export function analysisDraftStorageKey({ personId, studyId, baseRevision }: AnalysisDraftKey): string {
  return `${analysisDraftPrefix(personId, studyId)}${baseRevision}`;
}

function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function isStoredAnalysisSlice(value: unknown): value is AnalysisProtocolSlice {
  if (canonicalAnalysisProtocolJson(value as AnalysisProtocolSlice) === null) return false;
  const candidate = value as AnalysisProtocolSlice;
  if (!isInterviewLanguage(candidate.reading.language)) return false;
  return ANALYSIS_JOBS.every((job) => isProviderType(candidate.models[job].provider));
}

function cloneAnalysisSlice(slice: AnalysisProtocolSlice): AnalysisProtocolSlice {
  return {
    reading: {
      focus: slice.reading.focus,
      language: slice.reading.language,
      codebook: slice.reading.codebook.map((code) => ({
        id: code.id,
        label: code.label,
        ...(code.definition !== undefined ? { definition: code.definition } : {}),
        addedBy: code.addedBy,
      })),
    },
    models: {
      reading: { ...slice.models.reading },
      crossCase: { ...slice.models.crossCase },
      explore: { ...slice.models.explore },
    },
  };
}

function parseStoredAnalysisDraft(rawJson: string | null): StoredAnalysisDraft | null {
  const raw = JSON.parse(rawJson ?? 'null') as unknown;
  if (typeof raw !== 'object' || raw === null) return null;
  const { slice, baseSlice, at } = raw as { slice?: unknown; baseSlice?: unknown; at?: unknown };
  if (typeof at !== 'number' || !isStoredAnalysisSlice(slice)) return null;
  return {
    slice: cloneAnalysisSlice(slice),
    at,
    ...(isStoredAnalysisSlice(baseSlice) ? { baseSlice: cloneAnalysisSlice(baseSlice) } : {}),
  };
}

export function readAnalysisDraft(
  storage: Storage | null,
  key: AnalysisDraftKey,
): StoredAnalysisDraft | null {
  try {
    return parseStoredAnalysisDraft(storage?.getItem(analysisDraftStorageKey(key)) ?? null);
  } catch {
    return null;
  }
}

export function readLatestAnalysisDraft(
  storage: Storage | null,
  personId: string,
  studyId: string,
): (StoredAnalysisDraft & { baseRevision: number }) | null {
  if (!storage) return null;
  try {
    const prefix = analysisDraftPrefix(personId, studyId);
    let best: (StoredAnalysisDraft & { baseRevision: number }) | null = null;
    for (let i = 0; i < storage.length; i += 1) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(prefix)) continue;
      const suffix = storageKey.slice(prefix.length);
      if (!/^[1-9]\d{0,8}$/.test(suffix)) continue;
      const baseRevision = Number(suffix);
      let parsed: StoredAnalysisDraft | null = null;
      try {
        parsed = parseStoredAnalysisDraft(storage.getItem(storageKey));
      } catch {
        parsed = null;
      }
      if (!parsed) continue;
      if (
        !best
        || parsed.at > best.at
        || (parsed.at === best.at && baseRevision > best.baseRevision)
      ) {
        best = { ...parsed, baseRevision };
      }
    }
    return best;
  } catch {
    return null;
  }
}

export function clearSavedAnalysisDrafts(
  storage: Storage | null,
  personId: string,
  studyId: string,
  keepBaseRevision?: number,
): void {
  if (!storage) return;
  try {
    const prefix = analysisDraftPrefix(personId, studyId);
    const toRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const storageKey = storage.key(i);
      if (!storageKey || !storageKey.startsWith(prefix)) continue;
      const suffix = storageKey.slice(prefix.length);
      if (!/^[1-9]\d{0,8}$/.test(suffix)) continue;
      if (keepBaseRevision !== undefined && Number(suffix) === keepBaseRevision) continue;
      toRemove.push(storageKey);
    }
    for (const storageKey of toRemove) {
      storage.removeItem(storageKey);
    }
  } catch {
    // Nothing further needed if sessionStorage is unavailable.
  }
}

export function writeAnalysisDraft(
  storage: Storage | null,
  key: AnalysisDraftKey,
  slice: AnalysisProtocolSlice,
  at: number,
  baseSlice?: AnalysisProtocolSlice,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(
      analysisDraftStorageKey(key),
      JSON.stringify(baseSlice !== undefined ? { slice, baseSlice, at } : { slice, at }),
    );
    if (key.baseRevision > 0) {
      clearSavedAnalysisDrafts(storage, key.personId, key.studyId, key.baseRevision);
    }
    return true;
  } catch {
    clearAnalysisDraft(storage, key);
    return false;
  }
}

export function clearAnalysisDraft(storage: Storage | null, key: AnalysisDraftKey): void {
  try {
    storage?.removeItem(analysisDraftStorageKey(key));
  } catch {
    // Nothing further needed if sessionStorage is unavailable.
  }
}

/**
 * Parses bulk-pasted starter codes ("Label — optional definition" or
 * "Label: optional definition", one per line). Preserves internal hyphens in
 * code names (e.g. "Peer-to-peer check: Asking a classmate").
 */
export function parseStarterCodes(text: string): Array<{ label: string; definition?: string }> {
  const results: Array<{ label: string; definition?: string }> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const strippedBullet = trimmed.replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '').trim();
    const line = strippedBullet || trimmed;
    const sepMatch = /\s+[—–-]\s+|—|:/.exec(line);
    if (!sepMatch) {
      if (line) results.push({ label: line });
      continue;
    }
    const label = line.slice(0, sepMatch.index).trim();
    const definition = line.slice(sepMatch.index + sepMatch[0].length).trim();
    if (!label) continue;
    results.push(definition ? { label, definition } : { label });
  }
  return results;
}

export function modelName(choice: ModelChoice): string {
  return PROVIDER_MODELS[choice.provider].find((model) => model.id === choice.model)?.label ?? S.models.unlisted;
}

function providerName(provider: AIProviderType): string {
  return PROVIDER_OPTIONS.find((option) => option.id === provider)?.label ?? provider;
}

function allAnalysisModelsSame(models: AnalysisProtocolSlice['models']): boolean {
  return (
    sameModelChoice(models.reading, models.crossCase)
    && sameModelChoice(models.reading, models.explore)
  );
}

function stageFromHash(hash: string): StageId | null {
  if (hash === '#focus') return 'focus';
  if (hash === '#codebook') return 'codebook';
  if (hash === '#models') return 'models';
  return null;
}

function shortenWords(words: string, maxChars = 120): string {
  const normalized = words.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

const formatSavedTime = (at: number) =>
  new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

function savedByName(createdBy: StudyRevision['createdBy'], people: readonly Person[]): string | null {
  if (createdBy === 'upgrade') return 'upgrade';
  return personName(people, createdBy.by);
}

type SaveAnalysisReply = Awaited<ReturnType<AnalysisPlacePort['saveAnalysisProtocol']>>;

type NoticeState =
  | { kind: 'restored'; at: number }
  | { kind: 'refused'; problems: ProtocolProblem[] }
  | { kind: 'reply'; status: Exclude<SaveAnalysisReply['status'], 'saved' | 'stale'> }
  | { kind: 'not-saved' }
  | { kind: 'stale'; current: StudyRevision; people: Person[] };

function refusalWords(problems: readonly ProtocolProblem[]): string {
  const missing = problems.filter((problem) => problem.kind === 'missing-translation');
  if (missing.length > 0) {
    const languages = [...new Set(missing.map((problem) => problem.language))];
    return S.save.missingLanguages(missing.length, languages);
  }
  if (problems.some((problem) => problem.kind === 'too-large')) return S.save.tooLarge;
  return S.save.refused(problems.length);
}

type ProblemDestination =
  | { stage: 'focus'; fieldId: 'reading-focus' | 'reading-language' }
  | { stage: 'codebook'; codeIndex: number }
  | { stage: 'models'; job: AnalysisJob };

function locateAnalysisProblem(problem: ProtocolProblem): ProblemDestination | null {
  if (!('path' in problem)) return null;
  const [head, second, third] = problem.path;
  if (head === 'reading') {
    if (second === 'language') return { stage: 'focus', fieldId: 'reading-language' };
    if (second === 'codebook' && typeof third === 'number') return { stage: 'codebook', codeIndex: third };
    return { stage: 'focus', fieldId: 'reading-focus' };
  }
  if (head === 'models') {
    if (second === 'crossCase' || second === 'explore' || second === 'reading') {
      return { stage: 'models', job: second };
    }
    return { stage: 'models', job: 'reading' };
  }
  return null;
}

export interface AnalysisProtocolPlaceProps {
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  person: Person;
  found: StudyFound;
  port: AnalysisPlacePort;
  interviewsHref?: string;
  overviewHref?: string;
  onRefreshStudy?: () => void;
  /** This tab's storage for the draft; `sessionStorage` when omitted. */
  drafts?: Storage | null;
}

export function AnalysisProtocolPlace(props: AnalysisProtocolPlaceProps) {
  return (
    <Announcer>
      <AnalysisProtocolScreen {...props} />
    </Announcer>
  );
}

function AnalysisProtocolScreen({
  frame,
  person,
  found,
  port,
  interviewsHref = `/studies/${frame.studyId}/interviews`,
  overviewHref = `/studies/${frame.studyId}`,
  onRefreshStudy,
  drafts,
}: AnalysisProtocolPlaceProps) {
  const { studyId, role } = frame;
  const canEdit = role === 'owner' || role === 'write';
  const [storage] = useState(() => (drafts === undefined ? tabStorage() : drafts));

  const [base, setBase] = useState<{
    revision: number;
    protocol: Protocol;
    slice: AnalysisProtocolSlice;
    current: StudyRevision;
  }>(() => ({
    revision: found.current.revision,
    protocol: found.current.protocol,
    slice: extractAnalysisProtocol(found.current.protocol),
    current: found.current,
  }));
  const latestServerCurrentRef = useRef<StudyRevision>(found.current);

  const [draft, setDraft] = useState<AnalysisProtocolSlice>(() => extractAnalysisProtocol(found.current.protocol));
  const draftRef = useRef(draft);
  const draftEditSeq = useRef(0);
  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const [people, setPeople] = useState<Person[]>(() => withPeople([person], found.people));
  const [interviews, setInterviews] = useState<InterviewListItem[]>([]);
  const [readingsByInterviewId, setReadingsByInterviewId] = useState<Record<string, LoadedInterviewReadings>>({});

  const initialHashStage = typeof window !== 'undefined' ? stageFromHash(window.location.hash) : null;
  const [openStage, setOpenStage] = useState<StageId | null>(() => {
    if (!canEdit) return 'focus';
    if (initialHashStage) return initialHashStage;
    return found.current.protocol.reading.codebook.length === 0 ? 'focus' : null;
  });
  const openStageRef = useRef(openStage);
  useLayoutEffect(() => {
    openStageRef.current = openStage;
  }, [openStage]);

  const [activeCodeIndex, setActiveCodeIndex] = useState<number | null>(null);
  const [perTaskModels, setPerTaskModels] = useState<boolean>(() => !allAnalysisModelsSame(draft.models));
  const [choosingModelKey, setChoosingModelKey] = useState<AnalysisJob | 'all' | null>(null);

  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [kept, setKept] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);

  const stageHeadingRefs = useRef<Record<StageId, HTMLHeadingElement | null>>({
    focus: null,
    codebook: null,
    models: null,
  });
  const noticeRef = useRef<HTMLDivElement>(null);
  const attemptRef = useRef<{
    key: string;
    body: string;
    slice: AnalysisProtocolSlice;
    editSeq: number;
  } | null>(null);
  const busyRef = useRef(false);
  const requestSeq = useRef(0);
  const restoredFor = useRef<string | null>(null);
  const skipNextPersistClearRef = useRef(false);

  const focusStage = useFocusNext<StageId>((stage) => stageHeadingRefs.current[stage]);
  const focusProblemTarget = useFocusNext<
    | { kind: 'field'; id: string }
    | { kind: 'code'; index: number }
    | { kind: 'model'; key: AnalysisJob | 'all' }
  >((target) => {
    if (target.kind === 'field') return document.getElementById(target.id);
    if (target.kind === 'code') {
      const row = document.querySelector<HTMLElement>(`[data-list="codebook"] li[data-index="${target.index}"]`);
      return (
        row?.querySelector<HTMLElement>('[data-focus="field"] input, [data-focus="field"] textarea')
        ?? row?.querySelector<HTMLElement>('[data-focus="open"]')
        ?? stageHeadingRefs.current.codebook
      );
    }
    return (
      document.getElementById(`model-id-${target.key}`)
      ?? document.getElementById(`change-model-${target.key}`)
      ?? stageHeadingRefs.current.models
    );
  });

  const openAndFocusStage = useCallback(
    (target: StageId) => {
      if (!canEdit || openStageRef.current === target) {
        stageHeadingRefs.current[target]?.focus();
        return;
      }
      focusStage(target);
      setOpenStage(target);
    },
    [canEdit, focusStage],
  );

  // Focus the targeted stage heading when arriving with `#focus`, `#codebook`, or `#models`, or on `hashchange`.
  useLayoutEffect(() => {
    if (!initialHashStage) return;
    stageHeadingRefs.current[initialHashStage]?.focus({ preventScroll: true });
  }, [initialHashStage]);

  useEffect(() => {
    const handleHashChange = () => {
      const target = stageFromHash(window.location.hash);
      if (!target) return;
      openAndFocusStage(target);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [openAndFocusStage]);

  const {
    current: baseCurrent,
    protocol: baseProtocol,
    revision: baseRevision,
    slice: baseSlice,
  } = base;
  const { current: foundCurrent, people: foundPeople } = found;

  const draftKey = useMemo<AnalysisDraftKey>(
    () => ({ personId: person.id, studyId, baseRevision }),
    [baseRevision, person.id, studyId],
  );
  const dirty = !sameAnalysisProtocol(draft, baseSlice);

  // Restore this tab's working draft once for `(personId, studyId, baseRevision)`,
  // rebasing seamlessly when an orthogonal slice (such as Overview framing) bumped the revision.
  useEffect(() => {
    if (!canEdit) return;
    const tag = `${draftKey.personId}:${draftKey.studyId}:${draftKey.baseRevision}`;
    if (restoredFor.current === tag) return;
    restoredFor.current = tag;
    const exact = readAnalysisDraft(storage, draftKey);
    if (exact) {
      if (!sameAnalysisProtocol(exact.slice, baseSlice)) {
        skipNextPersistClearRef.current = true;
        setDraft(exact.slice);
        setKept(true);
        setNotice({ kind: 'restored', at: exact.at });
      }
      return;
    }

    const prior = readLatestAnalysisDraft(storage, person.id, studyId);
    if (!prior || prior.baseRevision === baseRevision || !prior.baseSlice) return;

    if (sameAnalysisProtocol(prior.baseSlice, baseSlice)) {
      clearSavedAnalysisDrafts(storage, person.id, studyId);
      if (!sameAnalysisProtocol(prior.slice, baseSlice)) {
        skipNextPersistClearRef.current = true;
        const storedOk = writeAnalysisDraft(storage, draftKey, prior.slice, prior.at, baseSlice);
        setDraft(prior.slice);
        setKept(storedOk);
        setNotice({ kind: 'restored', at: prior.at });
      }
      return;
    }

    // The analysis slice itself changed while away: keep the draft against its original baseSlice so Save surfaces the diff.
    if (!sameAnalysisProtocol(prior.slice, prior.baseSlice)) {
      restoredFor.current = `${person.id}:${studyId}:${prior.baseRevision}`;
      skipNextPersistClearRef.current = true;
      const pinnedProtocol = applyAnalysisProtocol(baseProtocol, prior.baseSlice);
      setBase({
        revision: prior.baseRevision,
        protocol: pinnedProtocol,
        slice: prior.baseSlice,
        current: baseCurrent,
      });
      setDraft(prior.slice);
      setKept(true);
      setNotice({ kind: 'restored', at: prior.at });
    } else {
      clearSavedAnalysisDrafts(storage, person.id, studyId);
    }
  }, [baseCurrent, baseProtocol, baseRevision, baseSlice, canEdit, draftKey, person.id, storage, studyId]);

  // If StudyProvider finishes an async refresh from an orthogonal place (e.g. Overview framing save) while mounted,
  // rebase non-analysis fields onto the new revision without losing edits.
  useEffect(() => {
    latestServerCurrentRef.current = foundCurrent;
    if (busyRef.current || foundCurrent.revision <= baseRevision) return;
    const incomingSlice = extractAnalysisProtocol(foundCurrent.protocol);
    if (!sameAnalysisProtocol(incomingSlice, baseSlice)) return;
    restoredFor.current = `${person.id}:${studyId}:${foundCurrent.revision}`;
    setPeople((prev) => withPeople(prev, foundPeople));
    setBase({
      revision: foundCurrent.revision,
      protocol: foundCurrent.protocol,
      slice: incomingSlice,
      current: foundCurrent,
    });
    if (canEdit) {
      if (!sameAnalysisProtocol(draftRef.current, incomingSlice)) {
        setKept(
          writeAnalysisDraft(
            storage,
            { personId: person.id, studyId, baseRevision: foundCurrent.revision },
            draftRef.current,
            Date.now(),
            incomingSlice,
          ),
        );
      } else {
        clearSavedAnalysisDrafts(storage, person.id, studyId);
        setKept(null);
      }
    }
  }, [baseRevision, baseSlice, canEdit, foundCurrent, foundPeople, person.id, storage, studyId]);

  // Persist dirty draft into scoped sessionStorage; clear once clean.
  useEffect(() => {
    const tag = `${draftKey.personId}:${draftKey.studyId}:${draftKey.baseRevision}`;
    if (!canEdit || restoredFor.current !== tag) return;
    if (skipNextPersistClearRef.current && !dirty) {
      skipNextPersistClearRef.current = false;
      return;
    }
    skipNextPersistClearRef.current = false;
    if (dirty) {
      setKept(writeAnalysisDraft(storage, draftKey, draft, Date.now(), baseSlice));
    } else {
      clearAnalysisDraft(storage, draftKey);
      setKept(null);
    }
  }, [baseSlice, canEdit, dirty, draft, draftKey, storage]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Synchronously focus actionable notices (conflicts, validation refusals, errors).
  useLayoutEffect(() => {
    if (notice && notice.kind !== 'restored') {
      noticeRef.current?.focus();
    }
  }, [notice]);

  // Load kept interviews and existing readings so Stage 2 can offer proposed codes and the aside can run test readings.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const listed = await listAllInterviews(port, studyId);
        if (cancelled || listed.status !== 'interviews') return;
        const sorted = [...listed.interviews].sort((a, b) => a.number - b.number);
        setInterviews(sorted);
        if (sorted.length === 0) return;

        const loadedEntries = await Promise.all(
          sorted.map(async (item) => {
            const reply = await port.listReadings({ interviewId: item.id }).catch(() => ({ status: 'unavailable' as const }));
            return reply.status === 'readings' ? { id: item.id, reply } : null;
          }),
        );
        if (cancelled) return;

        const byId: Record<string, LoadedInterviewReadings> = {};
        let mergedPeople: Person[] = [];
        for (const entry of loadedEntries) {
          if (!entry) continue;
          byId[entry.id] = {
            readings: entry.reply.readings,
            passages: entry.reply.passages,
            decisions: entry.reply.decisions,
          };
          mergedPeople = withPeople(mergedPeople, entry.reply.people);
        }
        if (mergedPeople.length > 0) {
          setPeople((prev) => withPeople(prev, mergedPeople));
        }
        setReadingsByInterviewId((prev) => ({ ...byId, ...prev }));
      } catch {
        // Non-blocking: protocol authoring still works even if interviews cannot be listed.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [port, studyId]);

  const handleReadingsLoaded = useCallback(
    (interviewId: string, loaded: LoadedInterviewReadings, named: readonly Person[]) => {
      if (named.length > 0) {
        setPeople((prev) => withPeople(prev, named));
      }
      setReadingsByInterviewId((prev) => ({ ...prev, [interviewId]: loaded }));
    },
    [],
  );

  // Discover model-proposed codes across existing interview readings that are not yet in the draft codebook.
  const proposedCodes = useMemo(() => {
    if (interviews.length === 0) return [];
    const perInterview: InterviewPassages[] = [];
    for (const interview of interviews) {
      const entry = readingsByInterviewId[interview.id];
      if (!entry) continue;
      const pinnedReading = selectPinnedReading(entry.readings, null);
      const modelPassages = entry.passages.filter((p): p is ModelPassage => p.source === 'reading');
      const pinned = modelPassages.filter((p) => p.readingId === pinnedReading?.id);
      const manual = entry.passages.filter((p): p is PersonPassage => p.source === 'person');
      perInterview.push({
        interviewId: interview.id,
        number: interview.number,
        passages: effectivePassages(pinned, manual, entry.decisions, modelPassages),
      });
    }
    if (perInterview.length === 0) return [];
    const existingLabels = new Set(
      draft.reading.codebook
        .map((code) => code.label.trim().toLowerCase())
        .filter((label) => label.length > 0),
    );
    const matrix = codeMatrix(draft.reading.codebook, perInterview);
    const rows: Array<{ label: string; interviews: number }> = [];
    for (const row of matrix) {
      if (row.code && 'proposed' in row.code) {
        const normalized = row.code.proposed.trim().toLowerCase();
        if (normalized && !existingLabels.has(normalized)) {
          rows.push({ label: row.code.proposed, interviews: row.interviews });
        }
      }
    }
    return rows;
  }, [draft.reading.codebook, interviews, readingsByInterviewId]);

  const change = useCallback((update: (current: AnalysisProtocolSlice) => AnalysisProtocolSlice) => {
    draftEditSeq.current += 1;
    setDraft((current) => update(current));
    setSavedMessage(null);
    setNotice((current) => (current?.kind === 'restored' || current?.kind === 'refused' ? null : current));
  }, []);

  const showProblem = (problem: ProtocolProblem) => {
    const dest = locateAnalysisProblem(problem);
    if (!dest) return;
    const stageWillChange = canEdit && openStageRef.current !== dest.stage;
    if (stageWillChange) setOpenStage(dest.stage);

    if (dest.stage === 'focus') {
      if (stageWillChange) focusProblemTarget({ kind: 'field', id: dest.fieldId });
      else document.getElementById(dest.fieldId)?.focus();
      return;
    }
    if (dest.stage === 'codebook') {
      const rowWillChange = activeCodeIndex !== dest.codeIndex;
      if (rowWillChange) setActiveCodeIndex(dest.codeIndex);
      if (stageWillChange || rowWillChange) {
        focusProblemTarget({ kind: 'code', index: dest.codeIndex });
      } else {
        const row = document.querySelector<HTMLElement>(`[data-list="codebook"] li[data-index="${dest.codeIndex}"]`);
        (
          row?.querySelector<HTMLElement>('[data-focus="field"] input, [data-focus="field"] textarea')
          ?? row?.querySelector<HTMLElement>('[data-focus="open"]')
        )?.focus();
      }
      return;
    }
    const unified = !perTaskModels && allAnalysisModelsSame(draftRef.current.models);
    const modelKey: AnalysisJob | 'all' = unified ? 'all' : dest.job;
    const perTaskWillChange = !unified && !perTaskModels;
    const pickerWillChange = choosingModelKey !== modelKey;
    if (perTaskWillChange) setPerTaskModels(true);
    if (pickerWillChange) setChoosingModelKey(modelKey);
    if (stageWillChange || perTaskWillChange || pickerWillChange) {
      focusProblemTarget({ kind: 'model', key: modelKey });
    } else {
      (document.getElementById(`model-id-${modelKey}`) ?? document.getElementById(`change-model-${modelKey}`))?.focus();
    }
  };

  const discard = () => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attemptRef.current = null;
    clearAnalysisDraft(storage, draftKey);
    clearSavedAnalysisDrafts(storage, person.id, studyId);
    const serverCurrent = latestServerCurrentRef.current;
    if (serverCurrent.revision > base.revision) {
      const serverSlice = extractAnalysisProtocol(serverCurrent.protocol);
      restoredFor.current = `${person.id}:${studyId}:${serverCurrent.revision}`;
      setBase({
        revision: serverCurrent.revision,
        protocol: serverCurrent.protocol,
        slice: serverSlice,
        current: serverCurrent,
      });
      setDraft(serverSlice);
    } else {
      setDraft(base.slice);
    }
    setNotice(null);
    setKept(null);
    setActiveCodeIndex(null);
    setChoosingModelKey(null);
    setSavedMessage(S.save.discarded);
  };

  const commitSaved = (
    revisionNumber: number,
    nextCurrent: StudyRevision,
    namedPeople: readonly Person[],
    alsoClearRevision?: number,
    preserveDraftIfEditedAfter?: number,
    silentOutcome = false,
  ) => {
    if (nextCurrent.revision >= latestServerCurrentRef.current.revision) {
      latestServerCurrentRef.current = nextCurrent;
    }
    clearAnalysisDraft(storage, draftKey);
    clearSavedAnalysisDrafts(storage, person.id, studyId);
    if (alsoClearRevision !== undefined && alsoClearRevision !== draftKey.baseRevision) {
      clearAnalysisDraft(storage, {
        personId: person.id,
        studyId,
        baseRevision: alsoClearRevision,
      });
    }
    restoredFor.current = `${person.id}:${studyId}:${revisionNumber}`;
    const nextSlice = extractAnalysisProtocol(nextCurrent.protocol);
    const editedInFlight =
      preserveDraftIfEditedAfter !== undefined && draftEditSeq.current !== preserveDraftIfEditedAfter;

    setPeople((prev) => withPeople(prev, namedPeople));
    setBase({
      revision: revisionNumber,
      protocol: nextCurrent.protocol,
      slice: nextSlice,
      current: nextCurrent,
    });
    setNotice(null);

    if (editedInFlight) {
      if (!sameAnalysisProtocol(draftRef.current, nextSlice)) {
        setKept(
          writeAnalysisDraft(
            storage,
            { personId: person.id, studyId, baseRevision: revisionNumber },
            draftRef.current,
            Date.now(),
            nextSlice,
          ),
        );
      } else {
        setKept(null);
      }
    } else {
      setDraft(nextSlice);
      setKept(null);
      if (!silentOutcome) {
        setSavedMessage(S.save.saved(revisionNumber));
      }
    }
    onRefreshStudy?.();
  };

  const save = async (
    expectedBase: AnalysisProtocolSlice = base.slice,
    expectedRevisionForCleanup: number = base.revision,
    silentOutcome = false,
  ): Promise<number | null> => {
    if (busyRef.current) return null;
    const editSeqAtStart = draftEditSeq.current;
    const candidateSlice = draftRef.current;
    const merged = applyAnalysisProtocol(base.protocol, candidateSlice);
    const checked = validateProtocol(merged);
    if (!checked.ok) {
      setNotice({ kind: 'refused', problems: checked.problems });
      return null;
    }

    const validatedSlice = extractAnalysisProtocol(checked.protocol);
    const attemptBody = `${canonicalAnalysisProtocolJson(expectedBase)}->${canonicalAnalysisProtocolJson(validatedSlice)}`;
    if (attemptRef.current?.body !== attemptBody) {
      attemptRef.current = {
        key: crypto.randomUUID(),
        body: attemptBody,
        slice: validatedSlice,
        editSeq: editSeqAtStart,
      };
    } else {
      attemptRef.current = {
        ...attemptRef.current,
        slice: validatedSlice,
        editSeq: editSeqAtStart,
      };
    }

    const seq = ++requestSeq.current;
    busyRef.current = true;
    setSaving(true);
    setNotice((current) => (current?.kind === 'restored' ? null : current));

    try {
      const reply = await port.saveAnalysisProtocol({
        studyId,
        base: expectedBase,
        analysis: validatedSlice,
        idempotencyKey: attemptRef.current.key,
      });
      if (requestSeq.current !== seq) return null;

      if (reply.status === 'saved') {
        attemptRef.current = null;
        if (reply.current.revision >= latestServerCurrentRef.current.revision) {
          latestServerCurrentRef.current = reply.current;
        }
        const exactRevision = reply.current.revision === reply.revision;
        const committedCurrent: StudyRevision = exactRevision
          ? reply.current
          : {
              studyId,
              revision: reply.revision,
              createdAt: Date.now(),
              createdBy: { by: person.id },
              protocol: applyAnalysisProtocol(reply.current.protocol, validatedSlice),
            };
        commitSaved(
          reply.revision,
          committedCurrent,
          exactRevision ? reply.people : [person],
          expectedRevisionForCleanup,
          editSeqAtStart,
          silentOutcome,
        );
        return reply.revision;
      }

      if (reply.status === 'stale') {
        latestServerCurrentRef.current = reply.current;
        setPeople((prev) => withPeople(prev, reply.people));
        setNotice({ kind: 'stale', current: reply.current, people: reply.people });
        return null;
      }

      if (reply.status === 'key-reused') {
        attemptRef.current = null;
      }
      setNotice({ kind: 'reply', status: reply.status });
      return null;
    } finally {
      if (requestSeq.current === seq) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  };

  const checkAmbiguousSave = async () => {
    if (busyRef.current) return;
    const seq = ++requestSeq.current;
    const editSeqAtStart = draftEditSeq.current;
    const attempted = attemptRef.current;
    busyRef.current = true;
    setChecking(true);
    try {
      const reply = await port.readStudy({ studyId });
      if (requestSeq.current !== seq) return;
      if (reply.status !== 'found') {
        setNotice({ kind: 'reply', status: 'unavailable' });
        return;
      }
      const { current, people: namedPeople } = reply;
      latestServerCurrentRef.current = current;
      const currentSlice = extractAnalysisProtocol(current.protocol);
      if (current.revision === base.revision && sameAnalysisProtocol(currentSlice, base.slice)) {
        setNotice({ kind: 'not-saved' });
        return;
      }
      if (attempted && sameAnalysisProtocol(currentSlice, attempted.slice)) {
        attemptRef.current = null;
        commitSaved(current.revision, current, namedPeople, undefined, attempted.editSeq);
        return;
      }
      if (!attempted && sameAnalysisProtocol(currentSlice, draftRef.current)) {
        commitSaved(current.revision, current, namedPeople, undefined, editSeqAtStart);
        return;
      }
      if (sameAnalysisProtocol(currentSlice, base.slice)) {
        // Orthogonal slice advanced revision while analysis slice is still at base!
        clearAnalysisDraft(storage, draftKey);
        clearSavedAnalysisDrafts(storage, person.id, studyId);
        restoredFor.current = `${person.id}:${studyId}:${current.revision}`;
        setBase({
          revision: current.revision,
          protocol: current.protocol,
          slice: currentSlice,
          current,
        });
        if (!sameAnalysisProtocol(draftRef.current, currentSlice)) {
          setKept(
            writeAnalysisDraft(
              storage,
              { personId: person.id, studyId, baseRevision: current.revision },
              draftRef.current,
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
      setPeople((prev) => withPeople(prev, namedPeople));
      setNotice({ kind: 'stale', current, people: namedPeople });
    } finally {
      if (requestSeq.current === seq) {
        busyRef.current = false;
        setChecking(false);
      }
    }
  };

  const useSavedVersion = (current: StudyRevision, namedPeople: readonly Person[]) => {
    if (busyRef.current) return;
    requestSeq.current += 1;
    draftEditSeq.current += 1;
    attemptRef.current = null;
    clearAnalysisDraft(storage, draftKey);
    clearSavedAnalysisDrafts(storage, person.id, studyId);
    latestServerCurrentRef.current = current;
    restoredFor.current = `${person.id}:${studyId}:${current.revision}`;
    const nextSlice = extractAnalysisProtocol(current.protocol);
    setPeople((prev) => withPeople(prev, namedPeople));
    setBase({
      revision: current.revision,
      protocol: current.protocol,
      slice: nextSlice,
      current,
    });
    setDraft(nextSlice);
    setNotice(null);
    setKept(null);
    setActiveCodeIndex(null);
    setChoosingModelKey(null);
    setSavedMessage(S.save.usingSaved(current.revision));
    onRefreshStudy?.();
  };

  const ensureSavedForTestReading = async (): Promise<EnsureSavedForTestResult> => {
    if (notice?.kind === 'stale') {
      noticeRef.current?.focus();
      return { status: 'blocked' };
    }
    if (sameAnalysisProtocol(draftRef.current, base.slice)) {
      return { status: 'already-clean', revision: base.revision };
    }
    const savedRevision = await save(base.slice, base.revision, true);
    return savedRevision !== null
      ? { status: 'saved', revision: savedRevision }
      : { status: 'blocked' };
  };

  const advanceToStage = (stage: StageId) => {
    openAndFocusStage(stage);
  };

  const researchQuestion = base.protocol.researchQuestion.trim();
  const focusWords = draft.reading.focus.trim();
  const focusSummary = (
    <Facts
      className="text-body"
      items={[
        S.focus.notesIn(languageName(draft.reading.language)),
        focusWords ? S.focus.quoted(shortenWords(focusWords)) : S.focus.noFocus,
      ]}
    />
  );

  const codebookLabels = draft.reading.codebook.map((code) => code.label.trim() || S.codebook.unnamed);
  const codebookSummary =
    codebookLabels.length === 0 ? (
      S.codebook.summaryEmpty
    ) : (
      <Facts
        className="text-body"
        items={[
          S.codebook.summaryCount(codebookLabels.length),
          S.codebook.summaryLabels(codebookLabels.slice(0, 4), Math.max(0, codebookLabels.length - 4)),
        ]}
      />
    );

  const modelsEqual = allAnalysisModelsSame(draft.models);
  const modelsSummary = modelsEqual ? (
    <Facts
      className="text-body"
      items={[
        S.models.allSame(modelName(draft.models.reading)),
        <Coordinate key="id">{draft.models.reading.model}</Coordinate>,
      ]}
    />
  ) : (
    <Facts
      className="text-body"
      items={ANALYSIS_JOBS.map((job) => S.models.summaryTask[job](modelName(draft.models[job])))}
    />
  );

  const showCompanion = canEdit && interviews.length > 0;
  const showActionBar = canEdit && (dirty || saving || savedMessage !== null);
  const actionStatus = !dirty
    ? null
    : kept === true
      ? S.status.keptInTab
      : kept === false
        ? S.status.notKept
        : S.status.unsaved;

  const expectedBaseForRetry =
    notice?.kind === 'stale' ? extractAnalysisProtocol(notice.current.protocol) : base.slice;
  const expectedRevisionForRetry =
    notice?.kind === 'stale' ? notice.current.revision : base.revision;

  return (
    <StudyFrame
      {...frame}
      actions={
        <a
          href={`/api/export/studies/${encodeURIComponent(studyId)}?format=analysis-protocol`}
          download
          className={QUIET_LINK}
        >
          {S.actions.downloadProtocol}
        </a>
      }
    >
      <div>
        <div className="max-w-[44rem] font-sans">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <Label>{S.context.researchQuestion}</Label>
            {canEdit ? (
              <TextLink href={overviewHref}>
                {researchQuestion ? S.context.editOnOverview : S.context.addOnOverview}
              </TextLink>
            ) : null}
          </div>
          <p
            className={
              researchQuestion
                ? 'mt-1 whitespace-pre-wrap text-body text-ink-900'
                : 'mt-1 text-body text-ink-500'
            }
          >
            {researchQuestion || S.context.noResearchQuestion}
          </p>
        </div>

        {notice?.kind === 'stale' ? (
          <p className="mt-4 font-sans text-meta text-ink-700">{S.save.startedFrom(base.revision)}</p>
        ) : null}

        {notice ? (
          <div ref={noticeRef} tabIndex={-1} className="mt-6 max-w-[44rem]">
            <AnalysisPlaceNotice
              notice={notice}
              draft={draft}
              personId={person.id}
              saving={saving}
              checking={checking}
              onShow={showProblem}
              onDiscard={discard}
              onCheck={() => void checkAmbiguousSave()}
              onRetry={() => void save(expectedBaseForRetry, expectedRevisionForRetry)}
              onUseSaved={useSavedVersion}
              onKeepMine={() => void save(expectedBaseForRetry, expectedRevisionForRetry)}
            />
          </div>
        ) : null}

        <div
          className={
            showCompanion
              ? 'mt-10 lg:grid lg:grid-cols-[minmax(0,44rem)_minmax(18rem,1fr)] lg:items-start lg:gap-12'
              : 'mt-10'
          }
        >
          <div className="min-w-0">
            <Stage
              id="focus"
              step={1}
              title={S.focus.title}
              intro={S.focus.intro}
              open={!canEdit || openStage === 'focus'}
              onOpen={canEdit ? () => setOpenStage('focus') : undefined}
              onClose={canEdit ? () => setOpenStage(null) : undefined}
              closeLabel={S.actions.done}
              onContinue={canEdit ? () => advanceToStage('codebook') : undefined}
              continueLabel={S.actions.continue}
              summary={focusSummary}
              changeLabel={S.actions.change}
              canEdit={canEdit}
              headingRef={(node) => {
                stageHeadingRefs.current.focus = node;
              }}
            >
              {canEdit ? (
                <>
                  <Field label={S.focus.focusField} htmlFor="reading-focus">
                    <textarea
                      id="reading-focus"
                      rows={4}
                      maxLength={PROTOCOL_LIMITS.focus}
                      value={draft.reading.focus}
                      onChange={(event) =>
                        change((current) => ({
                          ...current,
                          reading: { ...current.reading, focus: event.target.value },
                        }))
                      }
                      className="field-sizing-content max-h-[36rem] resize-y"
                    />
                  </Field>
                  <Field label={S.focus.languageField} htmlFor="reading-language">
                    <select
                      id="reading-language"
                      value={draft.reading.language}
                      onChange={(event) => {
                        const nextLang = event.target.value;
                        if (!isInterviewLanguage(nextLang)) return;
                        change((current) => ({
                          ...current,
                          reading: { ...current.reading, language: nextLang },
                        }));
                      }}
                      className="min-h-11 md:min-h-9"
                    >
                      {INTERVIEW_LANGUAGES.map((language) => (
                        <option key={language} value={language}>
                          {languageName(language)}
                        </option>
                      ))}
                    </select>
                  </Field>
                </>
              ) : (
                <dl className="space-y-3 font-sans">
                  <div>
                    <dt>
                      <Label>{S.focus.focusField}</Label>
                    </dt>
                    <dd className="mt-0.5 whitespace-pre-wrap text-body text-ink-900">
                      {focusWords || S.focus.noFocus}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <Label>{S.focus.languageField}</Label>
                    </dt>
                    <dd className="mt-0.5 text-body text-ink-900">{languageName(draft.reading.language)}</dd>
                  </div>
                </dl>
              )}
            </Stage>

            <Stage
              id="codebook"
              step={2}
              title={S.codebook.title}
              intro={S.codebook.intro}
              open={!canEdit || openStage === 'codebook'}
              onOpen={canEdit ? () => setOpenStage('codebook') : undefined}
              onClose={canEdit ? () => setOpenStage(null) : undefined}
              closeLabel={S.actions.done}
              onContinue={canEdit ? () => advanceToStage('models') : undefined}
              continueLabel={S.actions.continue}
              summary={codebookSummary}
              changeLabel={S.actions.change}
              canEdit={canEdit}
              headingRef={(node) => {
                stageHeadingRefs.current.codebook = node;
              }}
            >
              <CodebookStageContent
                codebook={draft.reading.codebook}
                personId={person.id}
                canEdit={canEdit}
                activeIndex={activeCodeIndex}
                onActiveIndex={setActiveCodeIndex}
                proposedCodes={proposedCodes}
                totalInterviews={interviews.length}
                onChange={(nextCodebook) =>
                  change((current) => ({
                    ...current,
                    reading: { ...current.reading, codebook: nextCodebook },
                  }))
                }
              />
            </Stage>

            <Stage
              id="models"
              step={3}
              title={S.models.title}
              intro={S.models.intro}
              open={!canEdit || openStage === 'models'}
              onOpen={canEdit ? () => setOpenStage('models') : undefined}
              onClose={canEdit ? () => setOpenStage(null) : undefined}
              closeLabel={S.actions.done}
              summary={modelsSummary}
              changeLabel={S.actions.change}
              canEdit={canEdit}
              headingRef={(node) => {
                stageHeadingRefs.current.models = node;
              }}
            >
              <ModelsStageContent
                models={draft.models}
                canEdit={canEdit}
                perTask={perTaskModels}
                onPerTaskChange={setPerTaskModels}
                choosing={choosingModelKey}
                onChoosingChange={setChoosingModelKey}
                onChange={(nextModels) =>
                  change((current) => ({
                    ...current,
                    models: nextModels,
                  }))
                }
              />
            </Stage>
          </div>

          {showCompanion ? (
            <div className="mt-10 min-w-0 lg:sticky lg:top-14 lg:mt-0">
              <TestReadingAside
                interviews={interviews}
                readingsByInterviewId={readingsByInterviewId}
                codebook={draft.reading.codebook}
                interviewsHref={interviewsHref}
                ensureSaved={ensureSavedForTestReading}
                port={port}
                onReadingsLoaded={handleReadingsLoaded}
              />
            </div>
          ) : null}
        </div>

        {showActionBar ? (
          <ActionBar className="mt-12" status={actionStatus} outcome={savedMessage}>
            {dirty && !saving && !checking && notice?.kind !== 'stale' ? (
              <Button variant="text" onClick={discard}>
                {S.actions.discardChanges}
              </Button>
            ) : null}
            {notice?.kind === 'stale' ? null : (
              <Button
                variant="primary"
                disabled={!dirty || checking}
                pending={saving && S.actions.saving}
                onClick={() => void save(base.slice, base.revision)}
              >
                {S.actions.save}
              </Button>
            )}
          </ActionBar>
        ) : null}
      </div>
    </StudyFrame>
  );
}

// ---------- Stage 2: Codebook ----------

type ListFocusTarget = 'open' | 'row' | 'up' | 'down' | 'field' | 'undo';

let nextCodeRowKey = 0;
const mintCodeRowKey = () => `code-row-${++nextCodeRowKey}`;

function CodebookStageContent({
  codebook,
  personId,
  canEdit,
  activeIndex,
  onActiveIndex,
  proposedCodes,
  totalInterviews,
  onChange,
}: {
  codebook: readonly Code[];
  personId: string;
  canEdit: boolean;
  activeIndex: number | null;
  onActiveIndex: (index: number | null) => void;
  proposedCodes: readonly { label: string; interviews: number }[];
  totalInterviews: number;
  onChange: (next: Code[]) => void;
}) {
  const announce = useAnnounce();
  const listRootRef = useRef<HTMLDivElement>(null);
  const pasteBoxRef = useRef<HTMLDivElement>(null);
  const pasteTriggerRef = useRef<HTMLButtonElement>(null);
  const focusPasteTrigger = useFocusNext<'paste'>(() => pasteTriggerRef.current);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const { said: outcome, say, clear: clearOutcome, ref: outcomeRef } = useOutcome<{ words: string }>();

  const [tracked, setTracked] = useState(() => ({
    items: codebook,
    keys: codebook.map(mintCodeRowKey),
  }));
  let keys = tracked.keys;
  if (codebook !== tracked.items) {
    keys = codebook.map(mintCodeRowKey);
    setTracked({ items: codebook, keys });
  }

  const [removed, setRemoved] = useState<{
    item: Code;
    index: number;
    key: string;
    after: readonly Code[];
  } | null>(null);
  const undoable = removed !== null && removed.after === codebook ? removed : null;

  const pendingFocus = useRef<{ index: number; target: ListFocusTarget } | null>(null);
  const previousActive = useRef<number | null>(null);

  useLayoutEffect(() => {
    const list = listRootRef.current;
    const find = (index: number, target: ListFocusTarget) =>
      target === 'undo'
        ? list?.querySelector<HTMLElement>('[data-focus="undo"]')
        : list?.querySelector<HTMLElement>(`li[data-index="${index}"] [data-focus="${target}"]`);
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (pending) {
      (
        find(pending.index, pending.target)
        ?? find(pending.index, 'row')
        ?? find(pending.index, 'open')
        ?? find(0, 'undo')
      )?.focus();
    } else if (activeIndex !== null && activeIndex !== previousActive.current) {
      const fieldRegion = find(activeIndex, 'field');
      (fieldRegion?.querySelector<HTMLElement>('input, textarea') ?? find(activeIndex, 'row'))?.focus();
    }
    previousActive.current = activeIndex;
  });

  useLayoutEffect(() => {
    if (pasteOpen) {
      pasteBoxRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    }
  }, [pasteOpen]);

  const emit = (next: Code[], nextKeys: string[]) => {
    setTracked({ items: next, keys: nextKeys });
    onChange(next);
  };

  const describeCode = (code: Code, index: number) =>
    code.label.trim() ? `“${code.label.trim()}”` : S.codebook.code(index);

  const moveCode = (index: number, to: number) => {
    clearOutcome();
    const next = [...codebook];
    const nextKeys = [...keys];
    [next[index], next[to]] = [next[to], next[index]];
    [nextKeys[index], nextKeys[to]] = [nextKeys[to], nextKeys[index]];
    const control = to < index ? 'up' : 'down';
    const stillThere = control === 'up' ? to > 0 : to < next.length - 1;
    pendingFocus.current = { index: to, target: stillThere ? control : 'row' };
    emit(next, nextKeys);
    onActiveIndex(to);
    announce(S.list.moved(to, next.length));
  };

  const removeCode = (index: number) => {
    clearOutcome();
    const what = describeCode(codebook[index], index);
    const next = codebook.filter((_, i) => i !== index);
    const nextKeys = keys.filter((_, i) => i !== index);
    setRemoved({ item: codebook[index], index, key: keys[index], after: next });
    pendingFocus.current =
      next.length === 0
        ? { index: 0, target: 'undo' }
        : { index: Math.min(index, next.length - 1), target: 'open' };
    emit(next, nextKeys);
    onActiveIndex(null);
    announce(S.list.removedAnnounce(what));
  };

  const undoRemove = () => {
    if (!undoable) return;
    clearOutcome();
    const next = [...codebook];
    const nextKeys = [...keys];
    next.splice(undoable.index, 0, undoable.item);
    nextKeys.splice(undoable.index, 0, undoable.key);
    setRemoved(null);
    pendingFocus.current = { index: undoable.index, target: 'open' };
    emit(next, nextKeys);
    announce(S.list.restored);
  };

  const updateCode = (index: number, nextItem: Code) => {
    const next = [...codebook];
    next[index] = nextItem;
    emit(next, [...keys]);
  };

  const closeCode = (index: number) => {
    pendingFocus.current = { index, target: 'open' };
    onActiveIndex(null);
  };

  const addBlankCode = () => {
    clearOutcome();
    const newCode: Code = {
      id: crypto.randomUUID(),
      label: '',
      addedBy: personId,
    };
    emit([...codebook, newCode], [...keys, mintCodeRowKey()]);
    onActiveIndex(codebook.length);
  };

  const parsedPaste = useMemo(() => parseStarterCodes(pasteText), [pasteText]);

  const commitPaste = () => {
    if (parsedPaste.length === 0) return;
    const seenLabels = new Set(
      codebook
        .map((entry) => entry.label.trim().toLowerCase())
        .filter((label) => label.length > 0),
    );
    const additions: Code[] = [];
    for (const candidate of parsedPaste) {
      const normalized = candidate.label.trim().toLowerCase();
      if (!normalized || seenLabels.has(normalized)) continue;
      seenLabels.add(normalized);
      additions.push({
        id: crypto.randomUUID(),
        label: candidate.label,
        ...(candidate.definition ? { definition: candidate.definition } : {}),
        addedBy: personId,
      });
    }
    setPasteText('');
    setPasteOpen(false);
    onActiveIndex(null);
    if (additions.length === 0) {
      say({ words: S.codebook.pastedAllExisting });
      return;
    }
    emit([...codebook, ...additions], [...keys, ...additions.map(mintCodeRowKey)]);
    say({ words: S.codebook.pasted(additions.length) });
  };

  const promoteProposedCode = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    const exists = codebook.some((entry) => entry.label.trim().toLowerCase() === trimmed.toLowerCase());
    if (exists) return;
    const promoted: Code = {
      id: crypto.randomUUID(),
      label: trimmed,
      addedBy: personId,
    };
    emit([...codebook, promoted], [...keys, mintCodeRowKey()]);
    say({ words: S.codebook.promoted(promoted.label) });
  };

  return (
    <div className="space-y-4 font-sans">
      {codebook.length === 0 ? <p className="text-body text-ink-500">{S.codebook.empty}</p> : null}

      <div ref={listRootRef} data-list="codebook">
        <BlockChrome label={S.codebook.title}>
          {codebook.map((item, index) => {
            const open = canEdit && activeIndex === index;
            const what = describeCode(item, index);
            return (
              <Block
                key={keys[index]}
                position={index + 1}
                count={codebook.length}
                open={open}
                onOpen={canEdit ? () => onActiveIndex(index) : undefined}
                controls={
                  open ? (
                    <>
                      {index > 0 ? (
                        <Button
                          variant="text"
                          data-focus="up"
                          aria-label={S.list.moveControl('up', what)}
                          onClick={() => moveCode(index, index - 1)}
                        >
                          {S.actions.moveUp}
                        </Button>
                      ) : null}
                      {index < codebook.length - 1 ? (
                        <Button
                          variant="text"
                          data-focus="down"
                          aria-label={S.list.moveControl('down', what)}
                          onClick={() => moveCode(index, index + 1)}
                        >
                          {S.actions.moveDown}
                        </Button>
                      ) : null}
                      <Button
                        variant="text"
                        aria-label={S.list.removeControl(what)}
                        onClick={() => removeCode(index)}
                      >
                        {S.actions.remove}
                      </Button>
                      <Button variant="text" className="ml-auto" onClick={() => closeCode(index)}>
                        {S.actions.done}
                      </Button>
                    </>
                  ) : undefined
                }
              >
                {open ? (
                  <div className="space-y-3">
                    <Field label={S.codebook.labelField}>
                      <input
                        type="text"
                        maxLength={PROTOCOL_LIMITS.codeLabel}
                        value={item.label}
                        onChange={(event) => updateCode(index, { ...item, label: event.target.value })}
                      />
                    </Field>
                    <Field label={S.codebook.definitionField}>
                      <textarea
                        rows={2}
                        maxLength={PROTOCOL_LIMITS.codeDefinition}
                        value={item.definition ?? ''}
                        onChange={(event) => {
                          const value = event.target.value;
                          const { definition: _prev, ...rest } = item;
                          updateCode(index, value === '' ? rest : { ...rest, definition: value });
                        }}
                        className="field-sizing-content max-h-[24rem] resize-y"
                      />
                    </Field>
                  </div>
                ) : (
                  <span className="block space-y-0.5">
                    <CodePart label={item.label.trim() || S.codebook.unnamed} />
                    {item.definition ? (
                      <span className="block text-meta text-ink-700">{item.definition}</span>
                    ) : null}
                  </span>
                )}
              </Block>
            );
          })}
        </BlockChrome>

        {undoable ? (
          <p className="flex flex-wrap items-baseline gap-x-3 pt-2 text-meta text-ink-500">
            <span>{S.list.removed(describeCode(undoable.item, undoable.index))}</span>
            <Button variant="text" data-focus="undo" onClick={undoRemove}>
              {S.actions.undo}
            </Button>
          </p>
        ) : null}
      </div>

      {canEdit ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Button variant="text" onClick={addBlankCode}>
              {S.codebook.add}
            </Button>
            {!pasteOpen ? (
              <Button
                ref={pasteTriggerRef}
                variant="text"
                onClick={() => {
                  clearOutcome();
                  setPasteOpen(true);
                }}
              >
                {S.codebook.pasteOpen}
              </Button>
            ) : null}
          </div>

          {pasteOpen ? (
            <div ref={pasteBoxRef} className="space-y-3 pl-3">
              <Field label={S.codebook.pasteField} hint={S.codebook.pasteHint}>
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(event) => setPasteText(event.target.value)}
                  className="field-sizing-content max-h-[28rem] resize-y"
                />
              </Field>
              <div className="flex flex-wrap gap-3">
                <Button variant="quiet" disabled={parsedPaste.length === 0} onClick={commitPaste}>
                  {S.codebook.pasteAdd}
                </Button>
                <Button
                  onClick={() => {
                    focusPasteTrigger('paste');
                    setPasteText('');
                    setPasteOpen(false);
                  }}
                >
                  {S.actions.cancel}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {proposedCodes.length > 0 ? (
        <div className="space-y-2 pt-2">
          <h3 className="text-body font-bold text-ink-900">{S.codebook.proposedHeading}</h3>
          <ul>
            {proposedCodes.map((entry) => (
              <li
                key={entry.label}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2"
              >
                <CodePart label={entry.label} proposed />
                <div className="flex flex-wrap items-baseline gap-x-4">
                  <span className="text-meta text-ink-500">
                    {S.codebook.interviewsCount(entry.interviews, totalInterviews)}
                  </span>
                  {canEdit ? (
                    <Button variant="text" onClick={() => promoteProposedCode(entry.label)}>
                      {S.codebook.addToCodebook}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {outcome ? (
        <Outcome ref={outcomeRef} size="meta">
          {outcome.words}
        </Outcome>
      ) : null}
    </div>
  );
}

// ---------- Stage 3: Analysis models ----------

const OTHER_MODEL_VALUE = 'other';

function ModelsStageContent({
  models,
  canEdit,
  perTask,
  onPerTaskChange,
  choosing,
  onChoosingChange,
  onChange,
}: {
  models: AnalysisProtocolSlice['models'];
  canEdit: boolean;
  perTask: boolean;
  onPerTaskChange: (next: boolean) => void;
  choosing: AnalysisJob | 'all' | null;
  onChoosingChange: (next: AnalysisJob | 'all' | null) => void;
  onChange: (next: AnalysisProtocolSlice['models']) => void;
}) {
  const effectivePerTask = perTask || !allAnalysisModelsSame(models);
  const focusChangeModel = useFocusNext<AnalysisJob | 'all'>((key) =>
    document.getElementById(`change-model-${key}`),
  );

  const rows: Array<{ key: AnalysisJob | 'all'; sentence: string; choice: ModelChoice }> =
    effectivePerTask
      ? ANALYSIS_JOBS.map((job) => ({
          key: job,
          sentence: S.models.one[job](modelName(models[job])),
          choice: models[job],
        }))
      : [
          {
            key: 'all',
            sentence: S.models.allSame(modelName(models.reading)),
            choice: models.reading,
          },
        ];

  const selectModel = (key: AnalysisJob | 'all', choice: ModelChoice) => {
    if (key === 'all') {
      onChange({
        reading: { ...choice },
        crossCase: { ...choice },
        explore: { ...choice },
      });
    } else {
      onChange({ ...models, [key]: { ...choice } });
    }
  };

  return (
    <div className="space-y-4 font-sans">
      <ul className="space-y-4">
        {rows.map((row) => (
          <li key={row.key} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <p className="text-body text-ink-900">{row.sentence}</p>
              {canEdit && choosing !== row.key ? (
                <Button
                  id={`change-model-${row.key}`}
                  variant="text"
                  aria-label={`${S.actions.change}, ${S.models.chooseFor[row.key].toLowerCase()}`}
                  onClick={() => onChoosingChange(row.key)}
                >
                  {S.actions.change}
                </Button>
              ) : null}
            </div>
            <p>
              <Facts
                items={[
                  <Coordinate key="id">{row.choice.model}</Coordinate>,
                  providerName(row.choice.provider),
                ]}
              />
            </p>
            {canEdit && choosing === row.key ? (
              <AnalysisModelPicker
                jobKey={row.key}
                legend={S.models.chooseFor[row.key]}
                value={row.choice}
                onChoose={(choice) => selectModel(row.key, choice)}
                onDone={() => {
                  focusChangeModel(row.key);
                  onChoosingChange(null);
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>

      {canEdit ? (
        <div>
          <Button
            variant="text"
            onClick={() => {
              onChoosingChange(null);
              if (effectivePerTask) {
                if (!allAnalysisModelsSame(models)) {
                  onChange({
                    reading: { ...models.reading },
                    crossCase: { ...models.reading },
                    explore: { ...models.reading },
                  });
                }
                onPerTaskChange(false);
              } else {
                onPerTaskChange(true);
              }
            }}
          >
            {effectivePerTask ? S.models.oneForAll : S.models.eachTask}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function AnalysisModelPicker({
  jobKey,
  legend,
  value,
  onChoose,
  onDone,
}: {
  jobKey: AnalysisJob | 'all';
  legend: string;
  value: ModelChoice;
  onChoose: (choice: ModelChoice) => void;
  onDone: () => void;
}) {
  const listed = PROVIDER_MODELS[value.provider].some((model) => model.id === value.model);
  const [other, setOther] = useState(!listed);
  const encodeKey = (choice: ModelChoice) => `${choice.provider}\u0000${choice.model}`;

  const handleChoose = (picked: string) => {
    if (picked === OTHER_MODEL_VALUE) {
      setOther(true);
      return;
    }
    const [provider, model] = picked.split('\u0000') as [AIProviderType, string];
    setOther(false);
    onChoose({ provider, model });
  };

  return (
    <div className="mt-2 space-y-3 pl-4">
      <ChoiceList
        legend={legend}
        hideLegend
        value={other ? OTHER_MODEL_VALUE : encodeKey(value)}
        onChange={handleChoose}
        groups={[
          ...PROVIDER_OPTIONS.map((provider) => ({
            label: provider.label,
            options: PROVIDER_MODELS[provider.id].map((model) => ({
              value: encodeKey({ provider: provider.id, model: model.id }),
              label: model.label,
              description: model.desc,
            })),
          })),
          { options: [{ value: OTHER_MODEL_VALUE, label: S.models.other }] },
        ]}
      >
        {other ? (
          <div className="grid gap-3 pl-7 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Field label={S.models.otherProvider} htmlFor={`model-provider-${jobKey}`}>
              <select
                id={`model-provider-${jobKey}`}
                value={value.provider}
                onChange={(event) => {
                  const nextProvider = event.target.value;
                  if (!isProviderType(nextProvider)) return;
                  onChoose({ provider: nextProvider, model: DEFAULT_MODEL_BY_PROVIDER[nextProvider] });
                }}
                className="min-h-11 md:min-h-9"
              >
                {PROVIDER_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={S.models.otherId} htmlFor={`model-id-${jobKey}`}>
              <input
                id={`model-id-${jobKey}`}
                type="text"
                value={value.model}
                onChange={(event) => onChoose({ ...value, model: event.target.value })}
                className="font-mono text-coord"
              />
            </Field>
          </div>
        ) : null}
      </ChoiceList>
      <Button variant="text" onClick={onDone}>
        {S.actions.done}
      </Button>
    </div>
  );
}

// ---------- Notices & Slice-CAS Conflict Comparison ----------

interface AnalysisDifferenceLine {
  position: number | null;
  text: string;
}

interface AnalysisDifferenceSection {
  section: string;
  noun?: string;
  saved: AnalysisDifferenceLine[];
  draft: AnalysisDifferenceLine[];
}

function unmatchedLines(a: readonly string[], b: readonly string[]): { a: number[]; b: number[] } {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const left: number[] = [];
  const right: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      left.push(i);
      i += 1;
    } else {
      right.push(j);
      j += 1;
    }
  }
  while (i < a.length) {
    left.push(i);
    i += 1;
  }
  while (j < b.length) {
    right.push(j);
    j += 1;
  }
  return { a: left, b: right };
}

function analysisSliceDifferences(
  saved: AnalysisProtocolSlice,
  draft: AnalysisProtocolSlice,
): AnalysisDifferenceSection[] {
  const sectionRows = (slice: AnalysisProtocolSlice) => [
    {
      section: S.focus.title,
      lines: [
        `${S.focus.focusField}: ${slice.reading.focus}`,
        `${S.focus.languageField}: ${languageName(slice.reading.language)}`,
      ],
      numbered: false,
      noun: undefined,
    },
    {
      section: S.codebook.title,
      lines: slice.reading.codebook.map(
        (code) => `${code.label}${code.definition ? `: ${code.definition}` : ''}`,
      ),
      numbered: true,
      noun: S.stale.nounCode,
    },
    {
      section: S.models.title,
      lines: ANALYSIS_JOBS.map((job) =>
        S.models.one[job](`${modelName(slice.models[job])} (${slice.models[job].model})`),
      ),
      numbered: false,
      noun: undefined,
    },
  ];

  const before = sectionRows(saved);
  const after = sectionRows(draft);
  return before.flatMap((entry, index) => {
    const { a, b } = unmatchedLines(entry.lines, after[index].lines);
    if (a.length === 0 && b.length === 0) return [];
    return [
      {
        section: entry.section,
        noun: entry.noun,
        saved: a.map((at) => ({ position: entry.numbered ? at + 1 : null, text: entry.lines[at] })),
        draft: b.map((at) => ({
          position: after[index].numbered ? at + 1 : null,
          text: after[index].lines[at],
        })),
      },
    ];
  });
}

function AnalysisPlaceNotice({
  notice,
  draft,
  personId,
  saving,
  checking,
  onShow,
  onDiscard,
  onCheck,
  onRetry,
  onUseSaved,
  onKeepMine,
}: {
  notice: NoticeState;
  draft: AnalysisProtocolSlice;
  personId: string;
  saving: boolean;
  checking: boolean;
  onShow: (problem: ProtocolProblem) => void;
  onDiscard: () => void;
  onCheck: () => void;
  onRetry: () => void;
  onUseSaved: (current: StudyRevision, people: readonly Person[]) => void;
  onKeepMine: () => void;
}) {
  const conflictHeadingId = useId();

  switch (notice.kind) {
    case 'restored':
      return (
        <Notice
          actions={
            <Button variant="text" disabled={saving || checking} onClick={onDiscard}>
              {S.actions.discard}
            </Button>
          }
        >
          <p>{S.save.restored(formatSavedTime(notice.at))}</p>
        </Notice>
      );

    case 'refused': {
      const targetProblem = notice.problems.find((p) => locateAnalysisProblem(p) !== null) ?? notice.problems[0];
      const canShow = locateAnalysisProblem(targetProblem) !== null;
      return (
        <Notice
          actions={
            canShow ? (
              <Button variant="text" onClick={() => onShow(targetProblem)}>
                {S.actions.showMe}
              </Button>
            ) : undefined
          }
        >
          <p>{refusalWords(notice.problems)}</p>
        </Notice>
      );
    }

    case 'not-saved':
      return (
        <Notice>
          <p>{S.save.notSavedAfterCheck}</p>
        </Notice>
      );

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
      const action: ReactNode =
        notice.status === 'ambiguous' ? (
          <Button variant="text" disabled={saving} pending={checking} onClick={onCheck}>
            {S.actions.check}
          </Button>
        ) : notice.status === 'unavailable' || notice.status === 'key-reused' ? (
          <Button variant="text" disabled={checking} pending={saving && S.actions.saving} onClick={onRetry}>
            {S.actions.tryAgain}
          </Button>
        ) : undefined;
      return (
        <Notice tone="error" actions={action}>
          <p>{words}</p>
        </Notice>
      );
    }

    case 'stale': {
      const { current, people } = notice;
      const self = current.createdBy !== 'upgrade' && current.createdBy.by === personId;
      const by = savedByName(current.createdBy, people);
      const differences = analysisSliceDifferences(extractAnalysisProtocol(current.protocol), draft);
      const sideLabel = (
        label: string,
        line: AnalysisDifferenceLine | undefined,
        other: AnalysisDifferenceLine | undefined,
        diff: AnalysisDifferenceSection,
      ) => {
        if (!line) return S.stale.absent(S.stale.at(label, diff.noun, other?.position ?? null), S.stale.nothing);
        return S.stale.at(label, diff.noun, line.position);
      };

      return (
        <section aria-labelledby={conflictHeadingId}>
          <Notice
            actions={
              <>
                <Button disabled={saving || checking} onClick={() => onUseSaved(current, people)}>
                  {S.stale.useSaved}
                </Button>
                <Button
                  variant="primary"
                  pending={(saving || checking) && S.actions.saving}
                  onClick={onKeepMine}
                >
                  {S.stale.keepMine}
                </Button>
              </>
            }
          >
            <h2 id={conflictHeadingId} className="font-sans text-body font-semibold text-ink-900">
              {self ? S.stale.leadSelf(current.revision) : S.stale.lead(by === 'upgrade' ? null : by, current.revision)}
            </h2>
            {differences.length === 0 ? (
              <p className="mt-3 font-sans text-body text-ink-700">{S.stale.same}</p>
            ) : (
              <div className="mt-3 space-y-4">
                <h3 className="sr-only">{S.stale.lists}</h3>
                {differences.map((diff) => {
                  const pairCount = Math.max(diff.saved.length, diff.draft.length);
                  return (
                    <div key={diff.section} className="space-y-3 pt-3">
                      <Label className="block">{diff.section}</Label>
                      {Array.from({ length: pairCount }, (_, idx) => {
                        const savedLine = diff.saved[idx];
                        const draftLine = diff.draft[idx];
                        return (
                          <div key={idx} className="whitespace-pre-wrap">
                            <Changes
                              before={{
                                label: sideLabel(
                                  S.stale.savedVersion(current.revision),
                                  savedLine,
                                  draftLine,
                                  diff,
                                ),
                                text: savedLine?.text ?? '',
                              }}
                              after={{
                                label: sideLabel(S.stale.myDraft, draftLine, savedLine, diff),
                                text: draftLine?.text ?? '',
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </Notice>
        </section>
      );
    }
  }
}
