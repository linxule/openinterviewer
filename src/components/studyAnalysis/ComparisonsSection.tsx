'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { personName, withPeople } from '@/components/interviews/port';
import { codeLabel } from '@/components/passages/shown';
import { useProvidedPorts } from '@/components/shell/ports';
import {
  Button,
  Citation,
  Code as CodePart,
  Coordinate,
  Empty,
  Facts,
  Field,
  Ground,
  Label,
  MarkRail,
  MarkedName,
  ModelEffortField,
  Outcome,
  Section,
  TextLink,
  Time,
  UnlocatedQuote,
  Verbatim,
  useFocusNext,
  type MarkedBy,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import type { Person } from '@/lib/people/types';
import type { Code, ModelChoice, Protocol } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  fetchProviderCatalog,
  resolveModelDefaultEffort,
  resolveSupportedEfforts,
  type ProviderCatalog,
} from '@/lib/providers/catalogTypes';
import {
  ANALYSIS_EFFORT,
  REASONING_EFFORT_LABELS,
  type ReasoningEffort,
} from '@/lib/providers/effort';
import { groupPatternCounts, patternCounts } from '@/lib/reading/crossCase';
import { sameModelAndEffort } from '@/lib/reading/passages';
import { targetKey, type PatternChange, type ResearcherDecision } from '@/lib/reading/types';
import type { CrossCaseRunStatus, CrossCaseSourcePassage, CrossCaseView } from '@/lib/storage/methods';
import { GroupChoice } from './GroupChoice';
import { groupedSelection, modelKey, type GroupableInterview, type Grouping } from './groups';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface PassageCitationContext {
  interviewNumber: number;
  turn: number | null;
  questionText: string | null;
  /** The turn's place in the recording ("14:32"), when the transcript holds one. */
  offset: string | null;
}

type PatternDecision = Extract<ResearcherDecision, { target: { kind: 'pattern' } }>;

export interface ComparisonsSectionProps {
  studyId: string;
  projectId: string;
  interviewsHref: string;
  studyHrefPrefix?: string;
  person: Person;
  people: readonly Person[];
  codebook: readonly Code[];
  /** The interviews a new comparison reads: all of the study's, or under a lens those that model has read or a person has marked. */
  interviews: readonly GroupableInterview[];
  totalInterviews: number;
  /** The model whose readings the place shows and a new comparison reads; null is each interview's latest reading. */
  readingLens: ModelChoice | null;
  /** The model the study's version names for comparisons. */
  studyModel: ModelChoice;
  interviewNumberById: ReadonlyMap<string, number>;
  passageContextById: ReadonlyMap<string, PassageCitationContext>;
  hasPassages: boolean;
  readings: readonly CrossCaseView[];
  runs: readonly CrossCaseRunStatus[];
  decisions: readonly ResearcherDecision[];
  canWrite: boolean;
  port: Pick<AnalysisPlacePort, 'requestCrossCase' | 'setDecision' | 'draftFollowup' | 'saveRevision'>;
  onReload: () => Promise<boolean>;
  onPatternDecision: (decision: PatternDecision, named?: readonly Person[]) => void;
}

const DAY = { day: 'numeric', month: 'short', year: 'numeric' } as const;

function nowMillis(): number {
  return Date.now();
}

function patternMark(change: PatternChange | null, authorName: string | null): MarkedBy {
  if (!change) return { kind: 'model' };
  const name = authorName ?? S.unknownPerson;
  if (change.kind === 'exclude') return { kind: 'model', decision: { kind: 'removed', name } };
  if (change.kind === 'edit') return { kind: 'model', decision: { kind: 'changed', name } };
  return { kind: 'model', decision: { kind: 'kept', name } };
}

export function ComparisonsSection({
  studyId,
  projectId,
  interviewsHref,
  studyHrefPrefix = '/studies',
  person,
  people,
  codebook,
  interviews,
  totalInterviews,
  readingLens,
  studyModel,
  interviewNumberById,
  passageContextById,
  hasPassages,
  readings,
  runs,
  decisions,
  canWrite,
  port,
  onReload,
  onPatternDecision,
}: ComparisonsSectionProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [message, setMessage] = useState<{ words: string; failed: boolean; canRefresh?: boolean } | null>(null);
  const providedPorts = useProvidedPorts();
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null);
  const [grouping, setGrouping] = useState<Grouping | null>(null);
  const [runModel, setRunModel] = useState<ModelChoice | null>(null);

  useEffect(() => {
    if (!canWrite || providedPorts) return;
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/dev/')) return;
    let cancelled = false;
    void fetchProviderCatalog().then((loaded) => {
      if (!cancelled && loaded) setCatalog(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [canWrite, providedPorts]);
  // One key for one request: other interviews, groups or models are another request, and take another key.
  const runKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editIdea, setEditIdea] = useState('');
  const [decisionBusyKey, setDecisionBusyKey] = useState<string | null>(null);
  const [patternMessages, setPatternMessages] = useState<Record<string, { words: string; failed: boolean }>>({});

  const [draftingPatternKey, setDraftingPatternKey] = useState<string | null>(null);
  const draftKeyByPatternRef = useRef<Map<string, string>>(new Map());
  const [followupDraft, setFollowupDraft] = useState<{
    patternKey: string;
    protocol: Protocol;
    name: string;
    researchQuestion: string;
    questions: string[];
  } | null>(null);
  const [creatingFollowup, setCreatingFollowup] = useState(false);
  const [createdFollowup, setCreatedFollowup] = useState<{
    patternKey: string;
    studyId: string;
    name: string;
  } | null>(null);
  const pendingCreateRef = useRef<{
    signature: string;
    studyId: string;
    idempotencyKey: string;
    protocol: Protocol;
  } | null>(null);

  const sectionHeadingRef = useRef<HTMLHeadingElement>(null);
  const activeCheckRef = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);
  const recoveryRef = useRef<HTMLParagraphElement>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const openComposerRef = useRef<HTMLButtonElement>(null);
  const editIdeaRef = useRef<HTMLTextAreaElement>(null);
  const followupNameRef = useRef<HTMLInputElement>(null);
  const createdRef = useRef<HTMLParagraphElement>(null);
  const patternOutcomeRefs = useRef<Map<string, HTMLParagraphElement>>(new Map());

  type FocusTarget = 'message' | 'composer' | 'openComposer' | 'afterActiveCheck' | 'edit' | 'followup' | 'created' | { kind: 'pattern'; key: string };
  const focusNext = useFocusNext<FocusTarget>((target) => {
    if (typeof target === 'object') return patternOutcomeRefs.current.get(target.key);
    if (target === 'composer') {
      const el = composerRef.current;
      return el?.querySelector<HTMLElement>('input:checked') ?? el?.querySelector<HTMLElement>('input, select, button') ?? null;
    }
    if (target === 'openComposer') return openComposerRef.current;
    if (target === 'afterActiveCheck') {
      return activeCheckRef.current ?? failureRef.current ?? recoveryRef.current ?? sectionHeadingRef.current;
    }
    if (target === 'edit') return editIdeaRef.current;
    if (target === 'followup') return followupNameRef.current;
    if (target === 'created') return createdRef.current;
    return messageRef.current;
  });

  const open = readings.find((entry) => entry.reading.id === selectedId) ?? readings[readings.length - 1] ?? null;
  const activeRun = runs.find((run) => run.state === 'pending' || run.state === 'claimed' || run.state === 'started') ?? null;
  const latestNonComplete = runs
    .filter((run) => run.state !== 'cancelled')
    .reduce<CrossCaseRunStatus | null>(
      (latest, run) => (latest === null || run.allocatedAt >= latest.allocatedAt ? run : latest),
      null,
    );
  const latestCompletedAt = readings.reduce<number | null>(
    (latest, entry) =>
      entry.completedAt != null && (latest === null || entry.completedAt > latest) ? entry.completedAt : latest,
    null,
  );
  const shownFailureRun =
    !activeRun
    && latestNonComplete !== null
    && (readings.length === 0 || (latestCompletedAt !== null && latestNonComplete.allocatedAt > latestCompletedAt))
      ? latestNonComplete
      : null;

  // Always a new sentence to draw, so saying the same words again after they were cleared still draws and focuses them.
  const say = (words: string, failed = false, canRefresh = false) => {
    setMessage({ words, failed, ...(canRefresh ? { canRefresh: true } : {}) });
    focusNext('message');
  };

  const tryReload = async (): Promise<boolean> => {
    try {
      return await onReload();
    } catch {
      return false;
    }
  };

  const refreshAfterRequest = async () => {
    setRefreshBusy(true);
    try {
      const reloaded = await tryReload();
      if (reloaded) {
        setComposerOpen(false);
        say(S.comparisons.requested);
      } else {
        say(S.comparisons.requestedNotRefreshed, false, true);
      }
    } finally {
      setRefreshBusy(false);
    }
  };

  const checkActiveStatus = async () => {
    setRefreshBusy(true);
    try {
      const reloaded = await tryReload();
      if (reloaded) {
        setMessage(null);
        focusNext('afterActiveCheck');
      } else {
        say(S.reply.unavailable, true);
      }
    } finally {
      setRefreshBusy(false);
    }
  };

  const selection = groupedSelection(grouping, interviews);
  const modelGroups = useMemo(() => {
    const baseGroups = buildModelGroupsWithCatalog(catalog);
    return baseGroups.map((group) => {
      if (group.provider !== studyModel.provider || !studyModel.model.trim()) return group;
      if (group.models.some((item) => item.id === studyModel.model)) return group;
      return {
        ...group,
        models: [{ id: studyModel.model, label: studyModel.model }, ...group.models],
      };
    });
  }, [catalog, studyModel.model, studyModel.provider]);
  const activeRunChoice: ModelChoice = runModel ?? {
    provider: studyModel.provider,
    model: studyModel.model,
    effort: studyModel.effort ?? ANALYSIS_EFFORT,
  };
  const activeRunEffort: ReasoningEffort = activeRunChoice.effort ?? ANALYSIS_EFFORT;
  const activeEffortOptions = useMemo(
    () =>
      buildEffortOptions(
        resolveSupportedEfforts(catalog, activeRunChoice.provider, activeRunChoice.model),
      ),
    [activeRunChoice.model, activeRunChoice.provider, catalog],
  );
  const effectiveModelOverride: ModelChoice | null = sameModelAndEffort(
    activeRunChoice,
    studyModel,
    ANALYSIS_EFFORT,
  )
    ? null
    : {
        provider: activeRunChoice.provider,
        model: activeRunChoice.model,
        effort: activeRunEffort,
      };

  const requestRun = async () => {
    const signature = JSON.stringify([
      [...selection.interviewIds].sort(),
      selection.groups?.map((group) => [group.id, group.label, [...group.interviewIds].sort()]) ?? null,
      readingLens ? modelKey(readingLens) : null,
      effectiveModelOverride
        ? `${modelKey(effectiveModelOverride)}:${effectiveModelOverride.effort ?? ANALYSIS_EFFORT}`
        : null,
    ]);
    if (runKeyRef.current?.signature !== signature) runKeyRef.current = { signature, key: crypto.randomUUID() };
    setRunBusy(true);
    setMessage(null);
    try {
      const reply = await port.requestCrossCase({
        studyId,
        interviewIds: selection.interviewIds,
        ...(selection.groups ? { groups: selection.groups } : {}),
        ...(readingLens ? { readingModel: readingLens } : {}),
        ...(effectiveModelOverride ? { model: effectiveModelOverride } : {}),
        idempotencyKey: runKeyRef.current.key,
      });
      if (reply.status === 'ambiguous') {
        say(S.comparisons.unconfirmed);
        return;
      }
      runKeyRef.current = null;
      if (reply.status === 'accepted' || reply.status === 'existing') {
        const reloaded = await tryReload();
        if (reloaded) {
          setComposerOpen(false);
          say(S.comparisons.requested);
        } else {
          say(S.comparisons.requestedNotRefreshed, false, true);
        }
        return;
      }
      if (reply.status === 'busy') {
        await tryReload();
        say(S.comparisons.busy);
        return;
      }
      if (reply.status === 'empty') {
        say(S.comparisons.noPassagesYet);
        return;
      }
      if (reply.status === 'limited') {
        say(S.comparisons.limited(reply.retryAfterSeconds));
        return;
      }
      if (reply.status === 'unread-by-model') {
        const numbers = reply.interviewIds
          .flatMap((id) => interviewNumberById.get(id) ?? [])
          .sort((a, b) => a - b);
        say(S.comparisons.unreadByModel(numbers));
        return;
      }
      say(S.reply[reply.status], true);
    } finally {
      setRunBusy(false);
    }
  };

  const decidePattern = async (
    crossCaseId: string,
    patternId: string,
    expectedVersion: number,
    change: PatternChange | null,
    doneWords: string,
  ) => {
    const target = { kind: 'pattern', crossCaseId, patternId } as const;
    const key = targetKey(target);
    setDecisionBusyKey(key);
    setPatternMessages((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const reply = await port.setDecision({ target, change, expectedVersion });
    setDecisionBusyKey(null);
    if (reply.status === 'saved') {
      onPatternDecision({ version: reply.version, by: person.id, at: nowMillis(), target, change });
      setEditingKey(null);
      setPatternMessages((prev) => ({ ...prev, [key]: { words: doneWords, failed: false } }));
      focusNext({ kind: 'pattern', key });
      return;
    }
    if (reply.status === 'conflict') {
      const current = reply.current as PatternDecision;
      onPatternDecision(current, reply.people);
      setEditingKey(null);
      const who = personName(withPeople(people, reply.people), current.by) ?? S.unknownPerson;
      const conflictWords = S.comparisons.conflictBy(who);
      setPatternMessages((prev) => ({ ...prev, [key]: { words: conflictWords, failed: false } }));
      focusNext({ kind: 'pattern', key });
      return;
    }
    const errWords = S.reply[reply.status];
    setPatternMessages((prev) => ({ ...prev, [key]: { words: errWords, failed: reply.status !== 'ambiguous' } }));
    focusNext({ kind: 'pattern', key });
  };

  const startFollowup = async (crossCaseId: string, patternId: string) => {
    const key = `${crossCaseId}:${patternId}`;
    let idempotencyKey = draftKeyByPatternRef.current.get(key);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      draftKeyByPatternRef.current.set(key, idempotencyKey);
    }
    setDraftingPatternKey(key);
    setCreatedFollowup(null);
    const reply = await port.draftFollowup({ studyId, crossCaseId, patternId, idempotencyKey });
    setDraftingPatternKey(null);
    if (reply.status === 'generated') {
      draftKeyByPatternRef.current.delete(key);
      pendingCreateRef.current = null;
      const questions = reply.protocol.guide
        .filter((item): item is Exclude<Protocol['guide'][number], { kind: 'profile' }> => item.kind !== 'profile')
        .filter((item) => item.kind === 'question' || item.kind === 'aspect')
        .map((item) => item.text);
      setFollowupDraft({
        patternKey: key,
        protocol: reply.protocol,
        name: reply.protocol.name,
        researchQuestion: reply.protocol.researchQuestion,
        questions,
      });
      focusNext('followup');
      return;
    }
    if (reply.status === 'in-progress') {
      say(S.comparisons.followupInProgress);
      return;
    }
    if (reply.status === 'unavailable') {
      say(S.reply.unavailable, true);
      return;
    }
    draftKeyByPatternRef.current.delete(key);
    if (reply.status === 'recovery-required') {
      say(S.comparisons.followupUncertain);
      return;
    }
    if (reply.status === 'limited') {
      say(S.comparisons.followupLimited);
      return;
    }
    say(S.comparisons.followupFailed, true);
  };

  const createFollowup = async () => {
    if (!followupDraft) return;
    const nextName = followupDraft.name.trim() || followupDraft.protocol.name;
    const nextQuestion = followupDraft.researchQuestion.trim() || followupDraft.protocol.researchQuestion;
    const signature = JSON.stringify([followupDraft.patternKey, nextName, nextQuestion]);
    let pending = pendingCreateRef.current?.signature === signature ? pendingCreateRef.current : null;
    if (!pending) {
      pending = {
        signature,
        studyId: crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
        protocol: {
          ...followupDraft.protocol,
          name: nextName,
          researchQuestion: nextQuestion,
          parentStudyId: studyId,
        },
      };
      pendingCreateRef.current = pending;
    }
    setCreatingFollowup(true);
    const reply = await port.saveRevision({
      studyId: pending.studyId,
      projectId,
      expectedRevision: 0,
      protocol: pending.protocol,
      idempotencyKey: pending.idempotencyKey,
    });
    setCreatingFollowup(false);
    if (reply.status === 'saved') {
      pendingCreateRef.current = null;
      const created = { patternKey: followupDraft.patternKey, studyId: pending.studyId, name: pending.protocol.name };
      setFollowupDraft(null);
      setCreatedFollowup(created);
      focusNext('created');
      return;
    }
    if (reply.status === 'key-reused') pendingCreateRef.current = null;
    if (reply.status === 'ambiguous') say(S.comparisons.unconfirmed);
    else say(S.reply[reply.status === 'stale' || reply.status === 'key-reused' ? 'invalid' : reply.status], true);
  };

  const snapshotMap = new Map<string, CrossCaseSourcePassage>(
    (open?.passages ?? []).map((passage) => [passage.id, passage]),
  );

  const renderPassageCitations = (ids: readonly string[]) => {
    const present = ids.flatMap((id) => {
      const snap = snapshotMap.get(id);
      return snap ? [snap] : [];
    });
    if (present.length === 0) return null;
    const locatedItems: Array<{ snap: CrossCaseSourcePassage; number: number; turn: number; questionText: string | null; offset: string | null }> = [];
    const unlocatedItems: Array<{ snap: CrossCaseSourcePassage; number: number | undefined }> = [];
    for (const snap of present) {
      const ctx = passageContextById.get(snap.id);
      const number = ctx?.interviewNumber ?? interviewNumberById.get(snap.interviewId);
      const turn = ctx?.turn ?? null;
      if (number !== undefined && turn !== null) {
        locatedItems.push({ snap, number, turn, questionText: ctx?.questionText ?? null, offset: ctx?.offset ?? null });
      } else {
        unlocatedItems.push({ snap, number });
      }
    }

    return (
      <>
        {locatedItems.length > 0 ? (
          <span className="space-x-1.5">
            {locatedItems.map(({ snap, number, turn, questionText, offset }) => (
              <Citation
                key={snap.id}
                label={S.turnLabel(number, turn)}
                question={questionText ?? undefined}
                words={snap.text}
                where={S.turnCoord(number, turn, offset)}
                action={<TextLink href={`${interviewsHref}/${number}#turn-${turn}`}>{S.openTranscript}</TextLink>}
              />
            ))}
          </span>
        ) : null}
        {unlocatedItems.length > 0 ? (
          <div className="mt-2 space-y-2">
            {unlocatedItems.map(({ snap, number }) => (
              <UnlocatedQuote key={snap.id} quote={snap.text} why={number === undefined ? 'deleted' : 'not-found'} where={number !== undefined ? S.interviewName(number) : undefined} />
            ))}
          </div>
        ) : null}
      </>
    );
  };

  const canRun = canWrite && !activeRun && hasPassages;
  const showComposer = canRun && (!open || composerOpen || shownFailureRun !== null);
  const canDismissComposer = Boolean(open) && shownFailureRun === null;
  const openComposerAction = canRun && open && !showComposer ? (
    <Button
      ref={openComposerRef}
      variant="text"
      aria-expanded={false}
      onClick={() => {
        setMessage(null);
        setComposerOpen(true);
        focusNext('composer');
      }}
    >
      {S.comparisons.runAgain}
    </Button>
  ) : undefined;

  const decisionMap = new Map(
    decisions.flatMap((decision) =>
      decision.target.kind === 'pattern' ? [[targetKey(decision.target), decision as PatternDecision] as const] : [],
    ),
  );

  return (
    <Section id="comparisons" title={S.comparisons.title} headingRef={sectionHeadingRef} actions={openComposerAction}>
      {message ? (
        <Outcome ref={messageRef} failed={message.failed} className="max-w-measure">
          {message.words}
          {message.canRefresh ? (
            <>
              {' '}
              <Button variant="text" pending={refreshBusy} onClick={() => void refreshAfterRequest()}>
                {S.comparisons.checkStatus}
              </Button>
            </>
          ) : null}
        </Outcome>
      ) : null}

      {activeRun ? (
        <p className="max-w-measure font-sans text-body text-ink-900">
          {S.comparisons.queued}{' '}
          <Button ref={activeCheckRef} variant="text" pending={refreshBusy} onClick={() => void checkActiveStatus()}>
            {S.comparisons.checkStatus}
          </Button>
        </p>
      ) : shownFailureRun?.state === 'failed' ? (
        <Outcome ref={failureRef} failed size="meta" className="max-w-measure">{S.comparisons.failed}</Outcome>
      ) : shownFailureRun?.state === 'recovery-required' ? (
        <p ref={recoveryRef} tabIndex={-1} className="max-w-measure font-sans text-meta text-ink-700">{S.comparisons.recoveryRequired}</p>
      ) : null}

      {showComposer ? (
        <div
          ref={composerRef}
          className="max-w-measure space-y-3 font-sans"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && canDismissComposer && !runBusy) {
              event.stopPropagation();
              setComposerOpen(false);
              focusNext('openComposer');
            }
          }}
        >
          {readingLens ? (
            <p className="text-meta text-ink-700">
              {S.comparisons.lensScope} <Coordinate>{modelKey(readingLens)}</Coordinate>
              {S.comparisons.lensScopeTail(interviews.length, totalInterviews)}
            </p>
          ) : null}
          <GroupChoice interviews={interviews} value={grouping} onChange={setGrouping} />
          <ModelEffortField<ReasoningEffort>
            idPrefix="comparison-lens"
            modelLabel={S.comparisons.modelField}
            effortLabel={S.comparisons.thinkingField}
            provider={activeRunChoice.provider}
            model={activeRunChoice.model}
            effort={activeRunEffort}
            groups={modelGroups}
            efforts={activeEffortOptions}
            defaultModelForProvider={(provider) => DEFAULT_MODEL_BY_PROVIDER[provider]}
            unlistedLabel={S.comparisons.unlistedModel}
            onModelChange={({ provider, model }) => {
              const supported = resolveSupportedEfforts(catalog, provider, model);
              const providerDefault = resolveModelDefaultEffort(catalog, provider, model);
              const effort = coerceEffortForModel(
                activeRunEffort,
                supported,
                ANALYSIS_EFFORT,
                providerDefault,
              );
              const nextChoice: ModelChoice = { provider, model, effort };
              setRunModel(sameModelAndEffort(nextChoice, studyModel, ANALYSIS_EFFORT) ? null : nextChoice);
            }}
            onEffortChange={(effort) => {
              const nextChoice: ModelChoice = {
                provider: activeRunChoice.provider,
                model: activeRunChoice.model,
                effort,
              };
              setRunModel(sameModelAndEffort(nextChoice, studyModel, ANALYSIS_EFFORT) ? null : nextChoice);
            }}
          />
          {open ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" pending={runBusy && S.comparisons.running} onClick={() => void requestRun()}>
                {S.comparisons.run}
              </Button>
              {canDismissComposer ? (
                <Button
                  disabled={runBusy}
                  onClick={() => {
                    setComposerOpen(false);
                    focusNext('openComposer');
                  }}
                >
                  {S.comparisons.cancelEdit}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {!open && !activeRun ? (
        <Empty
          action={
            canRun ? (
              <Button variant="primary" pending={runBusy && S.comparisons.running} onClick={() => void requestRun()}>
                {S.comparisons.run}
              </Button>
            ) : undefined
          }
        >
          {hasPassages ? S.comparisons.none : S.comparisons.noPassagesYet}
        </Empty>
      ) : null}

      {open ? (
        <div className="space-y-6">
          {readings.length > 1 ? (
            <Field label={S.comparisons.choose}>
              <select
                value={open.reading.id}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                {readings.map((entry, index) => (
                  <option key={entry.reading.id} value={entry.reading.id}>
                    {S.comparisons.option(
                      index + 1,
                      readings.length,
                      entry.completedAt ? new Intl.DateTimeFormat(undefined, DAY).format(entry.completedAt) : null,
                    )}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <div className="space-y-1 font-sans">
            <p>
              <Facts
                items={[
                  open.execution ? (
                    <>
                      {S.comparisons.by}{' '}
                      {open.execution.model === null ? (
                        S.comparisons.noModelNamed
                      ) : (
                        <Coordinate>{open.execution.model}</Coordinate>
                      )}
                      {open.completedAt ? (
                        <>
                          , <Time at={open.completedAt} />
                        </>
                      ) : null}
                    </>
                  ) : null,
                  open.model ? (
                    <>
                      {S.comparisons.requestedAs} <Coordinate>{modelKey(open.model)}</Coordinate>
                      {open.model.effort ? ` (${REASONING_EFFORT_LABELS[open.model.effort]})` : null}
                    </>
                  ) : null,
                  open.readingModel ? (
                    <>
                      {S.comparisons.readingsBy} <Coordinate>{modelKey(open.readingModel)}</Coordinate>
                    </>
                  ) : null,
                  S.comparisons.codebookVersion(open.specRevision),
                  S.comparisons.interviewsRead(open.sources.length),
                ]}
              />
            </p>
            {open.groups && open.groups.length > 0 ? (
              <div>
                <h3 className="font-sans text-body font-bold text-ink-900">{S.comparisons.groupsRead}</h3>
                <p>
                  <Facts items={open.groups.map((group) => S.groups.size(group.label, group.originalCount))} />
                </p>
              </div>
            ) : null}
            {(open.deletedInterviews ?? 0) > 0 ? (
              <p className="text-meta font-semibold text-ink-900">
                {S.comparisons.deletedNote(open.deletedInterviews ?? 0)}
              </p>
            ) : null}
          </div>

          <ul className="space-y-6">
            {open.reading.patterns.map((pattern) => {
              const pTarget = { kind: 'pattern', crossCaseId: open.reading.id, patternId: pattern.id } as const;
              const pKey = targetKey(pTarget);
              const pDecision = decisionMap.get(pKey);
              const change = pDecision?.change ?? null;
              const isExcluded = change?.kind === 'exclude';
              const shownHeading = pattern.heading;
              const shownIdea = change?.kind === 'edit' ? change.text : pattern.centralIdea;
              const authorName = pDecision ? personName(people, pDecision.by) ?? S.unknownPerson : null;
              const counts = patternCounts(pattern, open.sources, decisions);
              const groupCounts = open.groups ? groupPatternCounts(pattern, open.sources, open.groups, decisions) : [];
              const followupKey = `${open.reading.id}:${pattern.id}`;
              const isEditing = editingKey === pKey;
              const isBusy = decisionBusyKey === pKey;
              const isDecided = change?.kind === 'accept' || change?.kind === 'edit';
              const quietActions = isDecided && !isBusy && draftingPatternKey !== followupKey;
              const patternMessage = patternMessages[pKey];

              return (
                <li key={pattern.id} className="group/pattern">
                  <MarkRail by={patternMark(change, authorName)} className="space-y-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <h3 className={cn('text-heading text-ink-900', isExcluded && 'line-through text-ink-500')}>
                        {shownHeading}
                      </h3>
                      <span className="text-meta text-ink-500">
                        {change === null ? (
                          S.comparisons.patternSuggested
                        ) : change.kind === 'exclude' ? (
                          S.comparisons.patternRemovedBy(authorName ?? S.unknownPerson)
                        ) : (
                          <>
                            {change.kind === 'accept' ? S.comparisons.patternKeptPrefix : S.comparisons.patternEditedPrefix}
                            <MarkedName>{authorName ?? S.unknownPerson}</MarkedName>
                          </>
                        )}
                      </span>
                    </div>

                    {!isExcluded ? (
                      <p className="max-w-measure text-body text-ink-700">{shownIdea}</p>
                    ) : null}
                  </div>

                  {!isExcluded ? (
                    <div className="space-y-2">
                      <p className="text-meta font-medium text-ink-700">
                        {S.comparisons.countsLine(
                          counts.supported,
                          open.sources.length,
                          counts.challenged,
                          counts.noPassageCited,
                        )}
                      </p>
                      {groupCounts.length > 0 ? (
                        <ul className="space-y-0.5 text-meta text-ink-700">
                          {groupCounts.map((group) => (
                            <li key={group.id}>
                              {S.comparisons.groupCountsLine(
                                group.label,
                                group.supported,
                                group.interviews,
                                group.challenged,
                                group.noPassageCited,
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="space-y-1.5 text-meta text-ink-700">
                        {pattern.supporting.length > 0 ? (
                          <div>
                            <span className="mr-2 font-semibold text-ink-900">{S.comparisons.supportingLabel}:</span>
                            {renderPassageCitations(pattern.supporting)}
                          </div>
                        ) : null}
                        {pattern.challenging.length > 0 ? (
                          <div>
                            <span className="mr-2 font-semibold text-ink-900">{S.comparisons.challengingLabel}:</span>
                            {renderPassageCitations(pattern.challenging)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {isEditing && canWrite ? (
                    <form
                      className="max-w-measure space-y-3 pt-1"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!isBusy && editIdea.trim()) {
                          void decidePattern(
                            open.reading.id,
                            pattern.id,
                            pDecision?.version ?? 0,
                            { kind: 'edit', text: editIdea.trim() },
                            S.comparisons.findingUpdated,
                          );
                        }
                      }}
                    >
                      <Field label={S.comparisons.ideaField}>
                        <textarea
                          ref={editIdeaRef}
                          rows={3}
                          value={editIdea}
                          maxLength={8000}
                          onChange={(event) => setEditIdea(event.target.value)}
                        />
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="submit"
                          variant="primary"
                          disabled={!editIdea.trim()}
                          pending={isBusy && S.comparisons.savingEdit}
                        >
                          {S.comparisons.saveEdit}
                        </Button>
                        <Button disabled={isBusy} onClick={() => setEditingKey(null)}>
                          {S.comparisons.cancelEdit}
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {canWrite && !isEditing ? (
                    <div
                      className={cn(
                        'flex flex-wrap items-baseline gap-x-4 gap-y-1 pt-1',
                        quietActions &&
                          'transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/pattern:opacity-100 group-focus-within/pattern:opacity-100',
                      )}
                    >
                      {isExcluded ? (
                        <Button
                          variant="text"
                          pending={isBusy}
                          onClick={() =>
                            void decidePattern(open.reading.id, pattern.id, pDecision?.version ?? 0, null, S.comparisons.findingRestored)
                          }
                        >
                          {S.comparisons.restorePattern}
                        </Button>
                      ) : (
                        <>
                          {change?.kind !== 'accept' ? (
                            <Button
                              variant="text"
                              pending={isBusy}
                              onClick={() =>
                                void decidePattern(
                                  open.reading.id,
                                  pattern.id,
                                  pDecision?.version ?? 0,
                                  { kind: 'accept' },
                                  S.comparisons.findingKept,
                                )
                              }
                            >
                              {S.comparisons.keepPattern}
                            </Button>
                          ) : null}
                          <Button
                            variant="text"
                            pending={isBusy}
                            onClick={() => {
                              setEditIdea(shownIdea);
                              setEditingKey(pKey);
                              focusNext('edit');
                            }}
                          >
                            {S.comparisons.editPattern}
                          </Button>
                          <Button
                            variant="text"
                            pending={isBusy}
                            onClick={() =>
                              void decidePattern(
                                open.reading.id,
                                pattern.id,
                                pDecision?.version ?? 0,
                                { kind: 'exclude' },
                                S.comparisons.findingRemoved,
                              )
                            }
                          >
                            {S.comparisons.removePattern}
                          </Button>
                          <Button
                            variant="text"
                            pending={draftingPatternKey === followupKey && S.comparisons.draftingFollowup}
                            onClick={() => void startFollowup(open.reading.id, pattern.id)}
                          >
                            {S.comparisons.startFollowup}
                          </Button>
                        </>
                      )}
                    </div>
                  ) : null}

                  {patternMessage ? (
                    <Outcome
                      ref={(el) => {
                        if (el) patternOutcomeRefs.current.set(pKey, el);
                        else patternOutcomeRefs.current.delete(pKey);
                      }}
                      size="meta"
                      failed={patternMessage.failed}
                    >
                      {patternMessage.words}
                    </Outcome>
                  ) : null}

                  {followupDraft?.patternKey === followupKey && canWrite ? (
                    <Ground tone="wash" className="mt-2 max-w-measure space-y-3 p-5 sm:p-6">
                      <h4 className="font-sans text-body font-bold text-ink-900">{S.comparisons.followupHeading}</h4>
                      <Field label={S.comparisons.followupName}>
                        <input
                          ref={followupNameRef}
                          type="text"
                          value={followupDraft.name}
                          maxLength={200}
                          onChange={(event) =>
                            setFollowupDraft((prev) => (prev ? { ...prev, name: event.target.value } : null))
                          }
                        />
                      </Field>
                      <Field label={S.comparisons.followupQuestion}>
                        <textarea
                          rows={2}
                          value={followupDraft.researchQuestion}
                          maxLength={4000}
                          onChange={(event) =>
                            setFollowupDraft((prev) =>
                              prev ? { ...prev, researchQuestion: event.target.value } : null,
                            )
                          }
                        />
                      </Field>
                      <div className="space-y-1">
                        <Label>{S.comparisons.followupGuide}</Label>
                        <ol className="list-decimal space-y-1 pl-5 text-meta text-ink-700">
                          {followupDraft.questions.map((q, idx) => (
                            <li key={idx}>{q}</li>
                          ))}
                        </ol>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                        <Button
                          variant="primary"
                          pending={creatingFollowup && S.comparisons.creatingFollowup}
                          onClick={() => void createFollowup()}
                        >
                          {S.comparisons.createFollowup}
                        </Button>
                        <Button
                          disabled={creatingFollowup}
                          onClick={() => {
                            pendingCreateRef.current = null;
                            setFollowupDraft(null);
                          }}
                        >
                          {S.comparisons.cancelFollowup}
                        </Button>
                      </div>
                    </Ground>
                  ) : null}

                  {createdFollowup?.patternKey === followupKey ? (
                    <Outcome ref={createdRef}>
                      {S.comparisons.followupCreated(createdFollowup.name)}{' '}
                      <TextLink href={`${studyHrefPrefix}/${createdFollowup.studyId}/interview-protocol`}>
                        {S.comparisons.openFollowup}
                      </TextLink>
                    </Outcome>
                  ) : null}
                  </MarkRail>
                </li>
              );
            })}
          </ul>

          {open.reading.divergences.length > 0 ? (
            <div className="space-y-3 pt-2 font-sans">
              <h3 className="font-sans text-body font-bold text-ink-900">{S.comparisons.divergencesHeading}</h3>
              <ul className="space-y-4">
                {open.reading.divergences.map((divergence, idx) => (
                  <li key={idx} className="space-y-2 pl-4">
                    <p className="text-body font-semibold text-ink-900">{divergence.topic}</p>
                    <ul className="space-y-1.5 text-meta text-ink-700">
                      {divergence.positions.map((pos, pIdx) => (
                        <li key={pIdx} className="space-y-1">
                          <span className="block">{pos.description}</span>
                          {renderPassageCitations(pos.passages)}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {open.reading.limitations.length > 0 ? (
            <div className="space-y-2 pt-2 font-sans">
              <h3 className="font-sans text-body font-bold text-ink-900">{S.comparisons.limitationsHeading}</h3>
              <ul className="list-disc space-y-1 pl-5 max-w-measure text-meta text-ink-700">
                {open.reading.limitations.map((limitation, idx) => (
                  <li key={idx}>{limitation}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <Section
            id="comparison-snapshot"
            title={S.comparisons.snapshotTitle}
            level="h3"
            className="pt-4 font-sans"
            fold={{
              open: snapshotOpen,
              onToggle: () => setSnapshotOpen((prev) => !prev),
              summary: S.comparisons.snapshotSummary(open.passages?.length ?? 0, open.sources.length),
            }}
          >
            <ul className="font-sans">
              {open.sources.map((source) => {
                const number = interviewNumberById.get(source.interviewId);
                const sourcePassages = (open.passages ?? []).filter((p) => p.interviewId === source.interviewId);
                return (
                  <li key={source.interviewId} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold text-ink-900">
                        {number !== undefined ? S.interviewName(number) : S.deletedInterview}
                      </span>
                      {number !== undefined ? (
                        <TextLink href={`${interviewsHref}/${number}`}>{S.openTranscript}</TextLink>
                      ) : null}
                    </div>
                    {sourcePassages.length === 0 ? (
                      <p className="text-meta text-ink-500">{S.comparisons.snapshotNoPassages}</p>
                    ) : (
                      <ul className="space-y-2">
                        {sourcePassages.map((snap) => {
                          const rendered = snap.code ? codeLabel(snap.code, codebook) : null;
                          const ctx = passageContextById.get(snap.id);
                          const isLocated = ctx?.turn != null && number !== undefined;
                          return (
                            <li key={snap.id} className="space-y-0.5 pl-3">
                              <div className="text-meta">
                                {rendered ? (
                                  <CodePart label={rendered.label} proposed={rendered.proposed} />
                                ) : (
                                  <span className="text-ink-500">{S.noCode}</span>
                                )}
                              </div>
                              {isLocated ? (
                                <Verbatim size="prose" hang className="text-ink-900">
                                  {snap.text}
                                </Verbatim>
                              ) : (
                                <UnlocatedQuote quote={snap.text} why={number === undefined ? 'deleted' : 'not-found'} />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
        </div>
      ) : null}
    </Section>
  );
}
