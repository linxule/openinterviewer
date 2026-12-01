'use client';

import { useRef, useState } from 'react';
import { personName, withPeople } from '@/components/interviews/port';
import { codeLabel } from '@/components/passages/shown';
import {
  Button,
  Citation,
  Code as CodePart,
  Coordinate,
  Empty,
  Facts,
  Field,
  Label,
  MarkedName,
  Section,
  TextLink,
  Time,
  Verbatim,
  useFocusNext,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import type { Person } from '@/lib/people/types';
import type { Code, Protocol } from '@/lib/protocol/types';
import { patternCounts } from '@/lib/reading/crossCase';
import { targetKey, type PatternChange, type ResearcherDecision } from '@/lib/reading/types';
import type { CrossCaseRunStatus, CrossCaseSourcePassage, CrossCaseView } from '@/lib/storage/methods';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface PassageCitationContext {
  interviewNumber: number;
  turn: number | null;
  questionText: string | null;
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
  interviewIds: readonly string[];
  interviewNumberById: ReadonlyMap<string, number>;
  passageContextById: ReadonlyMap<string, PassageCitationContext>;
  hasPassages: boolean;
  readings: readonly CrossCaseView[];
  runs: readonly CrossCaseRunStatus[];
  decisions: readonly ResearcherDecision[];
  canWrite: boolean;
  port: Pick<AnalysisPlacePort, 'requestCrossCase' | 'setDecision' | 'draftFollowup' | 'saveRevision'>;
  onReload: () => Promise<void>;
  onPatternDecision: (decision: PatternDecision, named?: readonly Person[]) => void;
}

const DAY = { day: 'numeric', month: 'short', year: 'numeric' } as const;

function nowMillis(): number {
  return Date.now();
}

export function ComparisonsSection({
  studyId,
  projectId,
  interviewsHref,
  studyHrefPrefix = '/studies',
  person,
  people,
  codebook,
  interviewIds,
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
  const [runBusy, setRunBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const runKeyRef = useRef<string | null>(null);

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editIdea, setEditIdea] = useState('');
  const [decisionBusyKey, setDecisionBusyKey] = useState<string | null>(null);
  const [patternMessages, setPatternMessages] = useState<Record<string, string>>({});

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

  const messageRef = useRef<HTMLParagraphElement>(null);
  const editIdeaRef = useRef<HTMLTextAreaElement>(null);
  const followupNameRef = useRef<HTMLInputElement>(null);
  const createdRef = useRef<HTMLParagraphElement>(null);
  const patternOutcomeRefs = useRef<Map<string, HTMLParagraphElement>>(new Map());

  type FocusTarget = 'message' | 'edit' | 'followup' | 'created' | { kind: 'pattern'; key: string };
  const focusNext = useFocusNext<FocusTarget>((target) => {
    if (typeof target === 'object') return patternOutcomeRefs.current.get(target.key);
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

  const say = (words: string) => {
    if (message === words) {
      messageRef.current?.focus();
      return;
    }
    setMessage(words);
    focusNext('message');
  };

  const requestRun = async () => {
    runKeyRef.current ??= crypto.randomUUID();
    setRunBusy(true);
    setMessage(null);
    const reply = await port.requestCrossCase({
      studyId,
      interviewIds: [...interviewIds],
      idempotencyKey: runKeyRef.current,
    });
    setRunBusy(false);
    if (reply.status === 'ambiguous') {
      say(S.comparisons.unconfirmed);
      return;
    }
    runKeyRef.current = null;
    if (reply.status === 'accepted' || reply.status === 'existing') {
      await onReload();
      say(S.comparisons.requested);
      return;
    }
    if (reply.status === 'busy') {
      await onReload();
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
    say(S.reply[reply.status]);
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
      setPatternMessages((prev) => ({ ...prev, [key]: doneWords }));
      focusNext({ kind: 'pattern', key });
      return;
    }
    if (reply.status === 'conflict') {
      const current = reply.current as PatternDecision;
      onPatternDecision(current, reply.people);
      setEditingKey(null);
      const who = personName(withPeople(people, reply.people), current.by) ?? S.unknownPerson;
      const conflictWords = S.comparisons.conflictBy(who);
      setPatternMessages((prev) => ({ ...prev, [key]: conflictWords }));
      focusNext({ kind: 'pattern', key });
      return;
    }
    const errWords = S.reply[reply.status];
    setPatternMessages((prev) => ({ ...prev, [key]: errWords }));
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
        .filter((item) => item.kind === 'question')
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
      say(S.reply.unavailable);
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
    say(S.comparisons.followupFailed);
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
    say(
      reply.status === 'ambiguous'
        ? S.comparisons.unconfirmed
        : S.reply[reply.status === 'stale' || reply.status === 'key-reused' ? 'invalid' : reply.status],
    );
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
    const locatedItems: Array<{ snap: CrossCaseSourcePassage; number: number; turn: number; questionText: string | null }> = [];
    const unlocatedItems: Array<{ snap: CrossCaseSourcePassage; number: number | undefined }> = [];
    for (const snap of present) {
      const ctx = passageContextById.get(snap.id);
      const number = ctx?.interviewNumber ?? interviewNumberById.get(snap.interviewId);
      const turn = ctx?.turn ?? null;
      if (number !== undefined && turn !== null) {
        locatedItems.push({ snap, number, turn, questionText: ctx?.questionText ?? null });
      } else {
        unlocatedItems.push({ snap, number });
      }
    }

    return (
      <>
        {locatedItems.length > 0 ? (
          <span className="space-x-1.5">
            {locatedItems.map(({ snap, number, turn, questionText }) => (
              <Citation key={snap.id} label={S.turnLabel(number, turn)} question={questionText ?? undefined}>
                <span className="block space-y-1.5">
                  <span className="flex flex-wrap items-baseline justify-between gap-2 font-sans text-meta text-ink-500">
                    <Coordinate>{S.turnCoord(number, turn)}</Coordinate>
                    <TextLink href={`${interviewsHref}/${number}#turn-${turn}`}>{S.openTranscript}</TextLink>
                  </span>
                  <span className="block text-prose text-ink-900">{snap.text}</span>
                </span>
              </Citation>
            ))}
          </span>
        ) : null}
        {unlocatedItems.length > 0 ? (
          <div className="mt-2 space-y-2">
            {unlocatedItems.map(({ snap, number }) => (
              <div key={snap.id} className="border-l-2 border-dashed border-ink-900 pl-3 font-sans">
                <p className="text-meta text-ink-500">
                  {number !== undefined ? `${S.interviewName(number)} · ${S.notFoundInTranscript}` : S.notFoundInTranscript}
                </p>
                <p className="mt-0.5 text-body text-ink-700">{`“${snap.text}”`}</p>
              </div>
            ))}
          </div>
        ) : null}
      </>
    );
  };

  const runAction = canWrite && !activeRun && hasPassages ? (
    <Button variant="text" disabled={runBusy} onClick={() => void requestRun()}>
      {runBusy ? S.comparisons.running : open ? S.comparisons.runAgain : S.comparisons.run}
    </Button>
  ) : undefined;

  const decisionMap = new Map(
    decisions.flatMap((decision) =>
      decision.target.kind === 'pattern' ? [[targetKey(decision.target), decision as PatternDecision] as const] : [],
    ),
  );

  return (
    <Section id="comparisons" title={S.comparisons.title} intro={S.comparisons.intro} actions={open ? runAction : undefined}>
      {message ? (
        <p ref={messageRef} tabIndex={-1} className="max-w-measure font-sans text-body text-ink-900">
          {message}
        </p>
      ) : null}

      {activeRun ? (
        <p className="max-w-measure font-sans text-body text-ink-900">
          {S.comparisons.queued}{' '}
          <Button variant="text" onClick={() => void onReload()}>
            {S.comparisons.checkStatus}
          </Button>
        </p>
      ) : shownFailureRun?.state === 'failed' ? (
        <p className="max-w-measure font-sans text-meta text-error">{S.comparisons.failed}</p>
      ) : shownFailureRun?.state === 'recovery-required' ? (
        <p className="max-w-measure font-sans text-meta text-ink-700">{S.comparisons.recoveryRequired}</p>
      ) : null}

      {!open && !activeRun ? (
        <Empty
          action={
            canWrite && hasPassages ? (
              <Button variant="primary" disabled={runBusy} onClick={() => void requestRun()}>
                {runBusy ? S.comparisons.running : S.comparisons.run}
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
                  S.comparisons.codebookVersion(open.specRevision),
                  S.comparisons.interviewsRead(open.sources.length),
                ]}
              />
            </p>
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
              const followupKey = `${open.reading.id}:${pattern.id}`;
              const isEditing = editingKey === pKey;
              const isBusy = decisionBusyKey === pKey;

              return (
                <li
                  key={pattern.id}
                  className={cn(
                    'space-y-3 pl-4 font-sans',
                    isExcluded
                      ? 'border-l-2 border-ink-400'
                      : change
                        ? 'border-l-4 border-ink-900'
                        : 'border-l-2 border-dashed border-ink-900',
                  )}
                >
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
                          disabled={isBusy || !editIdea.trim()}
                        >
                          {isBusy ? S.comparisons.savingEdit : S.comparisons.saveEdit}
                        </Button>
                        <Button disabled={isBusy} onClick={() => setEditingKey(null)}>
                          {S.comparisons.cancelEdit}
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {canWrite && !isEditing ? (
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 pt-1">
                      {isExcluded ? (
                        <Button
                          variant="text"
                          disabled={isBusy}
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
                              disabled={isBusy}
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
                            disabled={isBusy}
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
                            disabled={isBusy}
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
                            disabled={draftingPatternKey === followupKey}
                            onClick={() => void startFollowup(open.reading.id, pattern.id)}
                          >
                            {draftingPatternKey === followupKey
                              ? S.comparisons.draftingFollowup
                              : S.comparisons.startFollowup}
                          </Button>
                        </>
                      )}
                    </div>
                  ) : null}

                  {patternMessages[pKey] ? (
                    <p
                      ref={(el) => {
                        if (el) patternOutcomeRefs.current.set(pKey, el);
                        else patternOutcomeRefs.current.delete(pKey);
                      }}
                      tabIndex={-1}
                      className="text-meta text-ink-900"
                    >
                      {patternMessages[pKey]}
                    </p>
                  ) : null}

                  {followupDraft?.patternKey === followupKey && canWrite ? (
                    <div className="mt-2 max-w-measure space-y-3 border-l-2 border-ink-900 bg-paper-2 p-4">
                      <Label>{S.comparisons.followupHeading}</Label>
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
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="primary"
                          disabled={creatingFollowup}
                          onClick={() => void createFollowup()}
                        >
                          {creatingFollowup ? S.comparisons.creatingFollowup : S.comparisons.createFollowup}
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
                    </div>
                  ) : null}

                  {createdFollowup?.patternKey === followupKey ? (
                    <p ref={createdRef} tabIndex={-1} className="text-body font-medium text-ink-900">
                      {S.comparisons.followupCreated(createdFollowup.name)}{' '}
                      <TextLink href={`${studyHrefPrefix}/${createdFollowup.studyId}/protocol`}>
                        {S.comparisons.openFollowup}
                      </TextLink>
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {open.reading.divergences.length > 0 ? (
            <div className="space-y-3 pt-2 font-sans">
              <Label>{S.comparisons.divergencesHeading}</Label>
              <ul className="space-y-4">
                {open.reading.divergences.map((divergence, idx) => (
                  <li key={idx} className="space-y-2 border-l-2 border-ink-300 pl-4">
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
              <Label>{S.comparisons.limitationsHeading}</Label>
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
            fold={{
              open: snapshotOpen,
              onToggle: () => setSnapshotOpen((prev) => !prev),
              summary: S.comparisons.snapshotSummary(open.passages?.length ?? 0, open.sources.length),
            }}
          >
            <ul className="divide-y divide-ink-300 border-y border-ink-300 font-sans">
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
                            <li key={snap.id} className="space-y-0.5 border-l-2 border-ink-300 pl-3">
                              <div className="text-meta">
                                {rendered ? (
                                  <CodePart label={rendered.label} proposed={rendered.proposed} />
                                ) : (
                                  <span className="text-ink-500">{S.noCode}</span>
                                )}
                              </div>
                              {isLocated ? (
                                <Verbatim size="prose" className="text-ink-900">
                                  {`“${snap.text}”`}
                                </Verbatim>
                              ) : (
                                <>
                                  <p className="text-meta text-ink-500">{S.notFoundInTranscript}</p>
                                  <p className="text-body text-ink-700">{`“${snap.text}”`}</p>
                                </>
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
