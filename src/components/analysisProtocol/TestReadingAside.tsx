'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { readingModelRef, servedModel } from '@/components/passages/compare';
import {
  Button,
  Code as CodePart,
  Coordinate,
  Facts,
  Field,
  Ground,
  Label,
  Outcome,
  READING_WORDS,
  TextLink,
  Time,
  UnlocatedQuote,
  Verbatim,
  useAnnounce,
  useOutcome,
} from '@/components/ui';
import type { AnalysisPlacePort } from '@/components/studyAnalysis/port';
import type { Person } from '@/lib/people/types';
import type { Code, ModelChoice } from '@/lib/protocol/types';
import { ANALYSIS_EFFORT, REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { selectPinnedReading, type ModelPassage } from '@/lib/reading/passages';
import type { Passage, ResearcherDecision } from '@/lib/reading/types';
import type { InterviewListItem, MethodReply } from '@/lib/storage/methods';
import { S } from './strings';

type ShownReading = Extract<MethodReply<'listReadings'>, { status: 'readings' }>['readings'][number];

export interface LoadedInterviewReadings {
  readings: ShownReading[];
  passages: Passage[];
  decisions: ResearcherDecision[];
}

export type EnsureSavedForTestResult =
  | { status: 'already-clean' | 'saved'; revision: number }
  | { status: 'blocked' };

export const TEST_READING_POLL_MS = 1500;
export const TEST_READING_MAX_POLLS = 20;

export interface TestReadingAsideProps {
  interviews: readonly InterviewListItem[];
  readingsByInterviewId: Readonly<Record<string, LoadedInterviewReadings>>;
  codebook: readonly Code[];
  readingModel: ModelChoice;
  dirty?: boolean;
  interviewsHref: string;
  ensureSaved: () => Promise<EnsureSavedForTestResult>;
  port: Pick<AnalysisPlacePort, 'listReadings' | 'requestReading'>;
  onReadingsLoaded: (interviewId: string, loaded: LoadedInterviewReadings, people: readonly Person[]) => void;
}

function isActiveReadingState(state: ShownReading['state']): boolean {
  return state === 'pending' || state === 'claimed' || state === 'started';
}

export function TestReadingAside({
  interviews,
  readingsByInterviewId,
  codebook,
  readingModel,
  dirty = false,
  interviewsHref,
  ensureSaved,
  port,
  onReadingsLoaded,
}: TestReadingAsideProps) {
  const headingId = useId();
  const announce = useAnnounce();
  const [selectedInterviewId, setSelectedInterviewId] = useState<string>(() => interviews[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const { said: message, say, clear, ref: outcomeRef } = useOutcome<{
    words: string;
    failed?: true;
    check?: true;
  }>();
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);
  const ambiguousRef = useRef<{ interviewId: string; expectedGeneration: number } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectedInterview =
    interviews.find((item) => item.id === selectedInterviewId) ?? interviews[0] ?? null;

  useEffect(() => {
    if (selectedInterview && selectedInterview.id !== selectedInterviewId) {
      ambiguousRef.current = null;
      setSelectedInterviewId(selectedInterview.id);
    }
  }, [selectedInterview, selectedInterviewId]);

  const loaded = selectedInterview ? readingsByInterviewId[selectedInterview.id] : undefined;
  const readings = loaded?.readings ?? [];
  const passages = loaded?.passages ?? [];

  const latest = readings.reduce<ShownReading | null>(
    (found, candidate) => (!found || candidate.generation > found.generation ? candidate : found),
    null,
  );
  const isWaiting = latest !== null && isActiveReadingState(latest.state);
  const latestComplete = selectPinnedReading(readings, null);

  const reloadInterviewReadings = useCallback(
    async (interviewId: string): Promise<LoadedInterviewReadings | null> => {
      try {
        const reply = await port.listReadings({ interviewId });
        if (!mountedRef.current || reply.status !== 'readings') return null;
        const next: LoadedInterviewReadings = {
          readings: reply.readings,
          passages: reply.passages,
          decisions: reply.decisions,
        };
        onReadingsLoaded(interviewId, next, reply.people);
        return next;
      } catch {
        return null;
      }
    },
    [onReadingsLoaded, port],
  );

  // If an interview was selected whose readings have not been loaded yet, load them on selection.
  useEffect(() => {
    if (!selectedInterview || readingsByInterviewId[selectedInterview.id]) return;
    void reloadInterviewReadings(selectedInterview.id);
  }, [readingsByInterviewId, reloadInterviewReadings, selectedInterview]);

  // Bounded unmount-safe polling while an active reading is pending/claimed/started.
  // Never call `useOutcome().say` from a timer: update the reading in place and
  // announce politely via `useAnnounce` so keyboard focus stays in whatever stage
  // field the researcher is editing (SYSTEM.md Laws 8 & 14).
  const activePollTarget =
    selectedInterview && latest && isActiveReadingState(latest.state)
      ? `${selectedInterview.id}:${latest.generation}`
      : null;

  useEffect(() => {
    if (!activePollTarget || !selectedInterview) return;
    const interviewId = selectedInterview.id;
    const interviewNumber = selectedInterview.number;
    let cancelled = false;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled || polls >= TEST_READING_MAX_POLLS) return;
      timer = setTimeout(async () => {
        if (cancelled) return;
        polls += 1;
        const refreshed = await reloadInterviewReadings(interviewId);
        if (cancelled) return;
        const newest = refreshed?.readings.reduce<ShownReading | null>(
          (found, candidate) => (!found || candidate.generation > found.generation ? candidate : found),
          null,
        ) ?? null;
        if (newest && isActiveReadingState(newest.state)) {
          scheduleNext();
        } else if (newest) {
          clear();
          if (newest.state === 'complete') {
            announce(S.testReading.ready(interviewNumber));
          } else if (newest.state === 'recovery-required') {
            announce(S.testReading.recoveryRequired);
          } else if (newest.state !== 'cancelled') {
            announce(S.testReading.failedRun);
          }
        }
      }, TEST_READING_POLL_MS);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [activePollTarget, announce, clear, reloadInterviewReadings, selectedInterview]);

  if (!selectedInterview) return null;

  const runTestReading = async () => {
    if (busy || isWaiting) return;
    const targetInterview = selectedInterview;
    clear();
    setBusy(true);
    try {
      const saveResult = await ensureSaved();
      if (!mountedRef.current || saveResult.status === 'blocked') return;
      const savedNow = saveResult.status === 'saved';

      let currentLoaded = readingsByInterviewId[targetInterview.id];
      if (!currentLoaded) {
        const fetched = await reloadInterviewReadings(targetInterview.id);
        if (!mountedRef.current) return;
        if (!fetched) {
          say({ words: S.reply.unavailable, failed: true });
          return;
        }
        currentLoaded = fetched;
      }

      const expectedGeneration = currentLoaded.readings.reduce(
        (max, candidate) => Math.max(max, candidate.generation),
        0,
      );
      const signature = `${targetInterview.id}:${expectedGeneration}:${saveResult.revision}`;
      const attempt =
        attemptRef.current?.signature === signature
          ? attemptRef.current
          : (attemptRef.current = { signature, key: crypto.randomUUID() });

      const reply = await port.requestReading({
        interviewId: targetInterview.id,
        expectedGeneration,
        idempotencyKey: attempt.key,
      });
      if (!mountedRef.current) return;

      if (reply.status === 'ambiguous') {
        ambiguousRef.current = {
          interviewId: targetInterview.id,
          expectedGeneration,
        };
        say({ words: S.testReading.unconfirmed, check: true });
        return;
      }
      ambiguousRef.current = null;
      attemptRef.current = null;

      if (reply.status === 'accepted' || reply.status === 'existing') {
        const refreshed = await reloadInterviewReadings(targetInterview.id);
        if (!mountedRef.current) return;
        const newest = refreshed?.readings.reduce<ShownReading | null>(
          (found, candidate) => (!found || candidate.generation > found.generation ? candidate : found),
          null,
        ) ?? null;
        const matchedRun =
          refreshed?.readings.find((r) => r.runId === reply.runId || r.generation === reply.generation)
          ?? newest;
        if (
          reply.status === 'existing'
          && matchedRun !== null
          && matchedRun.specRevision !== saveResult.revision
        ) {
          say({
            words: savedNow
              ? S.testReading.savedButOlderRunning(saveResult.revision, matchedRun.specRevision)
              : S.testReading.olderRunning(matchedRun.specRevision),
          });
          return;
        }
        const settledNow = matchedRun?.state === 'complete' && matchedRun.generation >= reply.generation;
        if (settledNow) {
          say({
            words: savedNow
              ? S.testReading.savedAndReady(targetInterview.number)
              : S.testReading.ready(targetInterview.number),
          });
        } else {
          say({
            words: savedNow
              ? S.testReading.savedAndQueued(targetInterview.number)
              : S.testReading.queued(targetInterview.number),
          });
        }
        return;
      }

      if (reply.status === 'state-changed') {
        const refreshed = await reloadInterviewReadings(targetInterview.id);
        if (!mountedRef.current) return;
        const newest = refreshed?.readings.reduce<ShownReading | null>(
          (found, candidate) => (!found || candidate.generation > found.generation ? candidate : found),
          null,
        ) ?? null;
        if (newest && isActiveReadingState(newest.state) && newest.specRevision !== saveResult.revision) {
          say({
            words: savedNow
              ? S.testReading.savedButOlderRunning(saveResult.revision, newest.specRevision)
              : S.testReading.olderRunning(newest.specRevision),
          });
        } else {
          say({
            words: savedNow
              ? S.testReading.savedAndStateChanged(saveResult.revision)
              : S.testReading.stateChanged,
          });
        }
        return;
      }

      if (reply.status === 'limited') {
        say({ words: S.testReading.limited(reply.retryAfterSeconds), failed: true });
        return;
      }

      say({ words: S.reply[reply.status], failed: true });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const checkStatus = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const refreshed = await reloadInterviewReadings(selectedInterview.id);
      if (!mountedRef.current) return;
      if (!refreshed) {
        say({ words: S.reply.unavailable, failed: true });
        return;
      }
      const newest = refreshed.readings.reduce<ShownReading | null>(
        (found, candidate) => (!found || candidate.generation > found.generation ? candidate : found),
        null,
      );
      const pendingAmbiguous =
        ambiguousRef.current?.interviewId === selectedInterview.id ? ambiguousRef.current : null;
      if (pendingAmbiguous) {
        ambiguousRef.current = null;
        attemptRef.current = null;
        if (!newest || newest.generation <= pendingAmbiguous.expectedGeneration) {
          say({ words: S.testReading.notStarted });
          return;
        }
        if (newest.state === 'complete') {
          say({ words: S.testReading.ready(selectedInterview.number) });
          return;
        }
        if (isActiveReadingState(newest.state)) {
          say({ words: S.testReading.queued(selectedInterview.number) });
          return;
        }
        say({
          words:
            newest.state === 'recovery-required'
              ? S.testReading.recoveryRequired
              : S.testReading.failedRun,
          failed: true,
        });
        return;
      }

      if (newest?.state === 'complete') {
        say({ words: S.testReading.ready(selectedInterview.number) });
      } else if (newest && isActiveReadingState(newest.state)) {
        say({ words: S.testReading.stillRunning });
      } else if (newest?.state === 'recovery-required') {
        say({ words: S.testReading.recoveryRequired, failed: true });
      } else if (newest && newest.state !== 'cancelled') {
        say({ words: S.testReading.failedRun, failed: true });
      } else {
        clear();
      }
    } finally {
      if (mountedRef.current) setChecking(false);
    }
  };

  const suggestedPassages = latestComplete
    ? passages.filter(
        (passage): passage is ModelPassage =>
          passage.source === 'reading' && passage.readingId === latestComplete.id,
      )
    : [];
  const codeById = new Map(codebook.map((entry) => [entry.id, entry.label]));
  const ref = latestComplete ? readingModelRef(latestComplete) : null;
  const served = latestComplete ? servedModel(latestComplete) : null;
  const latestNonComplete =
    !isWaiting
    && latest !== null
    && latest.state !== 'complete'
    && latest.state !== 'cancelled'
    && (!latestComplete || latest.generation > latestComplete.generation)
      ? latest
      : null;

  return (
    <aside aria-labelledby={headingId}>
      <Ground tone="wash" className="space-y-4 p-5 font-sans sm:p-6">
        <div className="space-y-1">
          <h2 id={headingId} className="font-sans text-heading text-ink-900">
            {S.testReading.title}
          </h2>
          <p className="text-meta text-ink-700">{S.testReading.intro}</p>
          <p>
            <Facts
              items={[
                <Coordinate key="model">{readingModel.model}</Coordinate>,
                S.models.thinkingFact(REASONING_EFFORT_LABELS[readingModel.effort ?? ANALYSIS_EFFORT]),
              ]}
            />
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-4">
          <Field label={S.testReading.interviewField}>
            <select
              value={selectedInterview.id}
              onChange={(event) => {
                ambiguousRef.current = null;
                clear();
                setSelectedInterviewId(event.target.value);
              }}
              className="min-h-11 md:min-h-9"
            >
              {interviews.map((item) => (
                <option key={item.id} value={item.id}>
                  {S.testReading.interviewLabel(item.number)}
                </option>
              ))}
            </select>
          </Field>
          <Button
            variant="quiet"
            disabled={isWaiting}
            pending={busy && S.testReading.running}
            onClick={() => void runTestReading()}
          >
            {dirty ? S.testReading.saveAndRun : S.testReading.run}
          </Button>
        </div>

        {isWaiting ? (
          <p className="flex flex-wrap items-baseline gap-x-3 text-body text-ink-900">
            <span>{S.testReading.waiting}</span>
            <Button variant="text" pending={checking} onClick={() => void checkStatus()}>
              {S.testReading.checkStatus}
            </Button>
          </p>
        ) : null}

        {latestNonComplete ? (
          <p className="text-meta text-error">
            {latestNonComplete.state === 'recovery-required'
              ? S.testReading.recoveryRequired
              : S.testReading.failedRun}
          </p>
        ) : null}

        {message ? (
          <Outcome ref={outcomeRef} size="meta" failed={message.failed}>
            {message.words}{' '}
            {message.check ? (
              <Button variant="text" pending={checking} onClick={() => void checkStatus()}>
                {S.actions.check}
              </Button>
            ) : null}
          </Outcome>
        ) : null}

        {latestComplete ? (
          <div className="space-y-4 pt-1">
            <p>
              <Facts
                items={[
                  latestComplete.execution || latestComplete.model ? (
                    <>
                      {READING_WORDS.by}{' '}
                      {ref === null ? S.testReading.noModelNamed : <Coordinate>{ref}</Coordinate>}
                      {latestComplete.completedAt === null ? null : (
                        <>
                          , <Time at={latestComplete.completedAt} />
                        </>
                      )}
                    </>
                  ) : latestComplete.completedAt === null ? null : (
                    <Time at={latestComplete.completedAt} />
                  ),
                  served ? (
                    <>
                      {S.testReading.served} <Coordinate>{served}</Coordinate>
                    </>
                  ) : null,
                  S.testReading.versionFact(latestComplete.specRevision),
                ]}
              />
            </p>

            <p className="whitespace-pre-wrap text-body text-ink-900">
              {latestComplete.summary ?? S.testReading.noSummary}
            </p>

            {suggestedPassages.length === 0 ? (
              <p className="text-meta text-ink-500">{S.testReading.noPassages}</p>
            ) : (
              <div className="space-y-3">
                <Label className="block">{S.testReading.suggestedHeading(suggestedPassages.length)}</Label>
                <ul className="space-y-4">
                  {suggestedPassages.map((passage) => {
                    const resolvedCode =
                      passage.code === null
                        ? null
                        : 'codeId' in passage.code
                          ? { label: codeById.get(passage.code.codeId) ?? passage.code.codeId, proposed: !codeById.has(passage.code.codeId) }
                          : { label: passage.code.proposed, proposed: true };
                    return (
                      <li key={passage.id} className="space-y-1.5">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                          {resolvedCode ? (
                            <CodePart label={resolvedCode.label} proposed={resolvedCode.proposed} />
                          ) : (
                            <span className="text-meta text-ink-500">{S.testReading.noCode}</span>
                          )}
                          {passage.span ? <Coordinate>t.{passage.span.turn}</Coordinate> : null}
                        </div>
                        {passage.span ? (
                          <Verbatim hang size="prose" className="text-ink-900">
                            {passage.text}
                          </Verbatim>
                        ) : (
                          <UnlocatedQuote
                            quote={passage.text}
                            why="not-found"
                            where={S.testReading.interviewLabel(selectedInterview.number)}
                          />
                        )}
                        {passage.modelReason ? (
                          <p className="text-meta text-ink-700">{passage.modelReason}</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        ) : !isWaiting ? (
          <p className="text-meta text-ink-500">{S.testReading.noneYet}</p>
        ) : null}

        <div className="pt-1">
          <TextLink href={`${interviewsHref}/${selectedInterview.number}`}>
            {S.testReading.openTranscript}
          </TextLink>
        </div>
      </Ground>
    </aside>
  );
}
