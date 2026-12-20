'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Empty,
  ENDING_WORDS,
  Facts,
  InlineLink,
  Outcome,
  Register,
  RegisterRow,
  SaidRow,
  SearchField,
  StudyFrame,
  Time,
  useFocusNext,
  useOutcome,
  type StudyFrameProps,
} from '@/components/ui';
import { DEFAULT_INTERVIEW_LANGUAGE, type InterviewLanguage } from '@/lib/i18n/languages';
import { MAX_SEARCH_CHARS } from '@/lib/reading/locate';
import type { InterviewListItem, SearchMatch } from '@/lib/storage/methods';
import { ImportInterview, type ImportCompleted } from './ImportInterview';
import { listAllInterviews, type InterviewsPort } from './port';
import { searchInterviews, searchesWords, type Match } from './search';
import { S } from './strings';

export interface InterviewsListProps {
  /** The study's frame, from the shell. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  port: Pick<InterviewsPort, 'listInterviews' | 'searchInterviews' | 'importInterview' | 'requestReading'>;
  /** This place's address: interview 12 is `<href>/12`, its turn 4 `<href>/12#turn-4`. */
  href: string;
  /** The study's primary language, pre-selected when importing a transcript. */
  defaultLanguage?: InterviewLanguage;
  /** Opens transcript import on arrival (`?import=1` from New study or Overview) when the person can edit. */
  initialImportOpen?: boolean;
}

type Loaded = { status: 'loading' } | { status: 'interviews'; interviews: InterviewListItem[] } | { status: keyof typeof S.load };
/** What the store found for the words searched for: every place they were said. */
type Words = { status: 'none' | 'searching' | 'failed' | 'invalid' } | { status: 'found'; said: SearchMatch[] };

/** How an interview ended, in the agreed words; a 5.x record does not say. */
export function endingWords(interview: InterviewListItem): string {
  if (interview.imported) return S.importedRecord.origin;
  return interview.ended ? ENDING_WORDS[interview.ended.how] : S.endingUnknown;
}

function interviewFacts(interview: InterviewListItem) {
  return [
    <Time key="at" at={interview.completedAt} />,
    endingWords(interview),
    interview.imported?.sourceLabel ?? null,
    interview.readingStatus ? S.list.readingStatus[interview.readingStatus] : null,
  ];
}

/**
 * The Interviews place: every kept interview as a row that is a link, newest
 * first, transcript import for people who can edit, and one search for a
 * number, a participant's reference or words that were said. Search shows
 * every match and never opens one by itself.
 */
export function InterviewsList({
  frame,
  port,
  href,
  defaultLanguage = DEFAULT_INTERVIEW_LANGUAGE,
  initialImportOpen = false,
}: InterviewsListProps) {
  const { studyId } = frame;
  const canWrite = frame.role !== 'read';
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [importing, setImporting] = useState(() => canWrite && initialImportOpen);
  const [batchReadingProgress, setBatchReadingProgress] = useState<{ current: number; total: number } | null>(null);
  const [query, setQuery] = useState('');
  const [words, setWords] = useState<Words>({ status: 'none' });
  // Clearing the search empties the field, which keeps its own text.
  const [cleared, setCleared] = useState(0);
  const latest = useRef(0);
  const prevInitialImportOpen = useRef(initialImportOpen);
  const readingKeysRef = useRef<Map<string, string>>(new Map());

  const importTriggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusNext = useFocusNext((to: 'trigger' | 'file') =>
    to === 'trigger' ? importTriggerRef.current : fileInputRef.current,
  );
  const {
    said: importedOutcome,
    say: sayImported,
    clear: clearImported,
    ref: importedRef,
  } = useOutcome<{ words: string; number: number | null }>();
  const {
    said: batchReadingOutcome,
    say: sayBatchReading,
    clear: clearBatchReading,
    ref: batchReadingRef,
  } = useOutcome<{ words: string; failed: boolean }>();

  useEffect(() => {
    if (!prevInitialImportOpen.current && initialImportOpen && canWrite) {
      clearImported();
      clearBatchReading();
      focusNext('file');
      setImporting(true);
    }
    prevInitialImportOpen.current = initialImportOpen;
  }, [initialImportOpen, canWrite, clearImported, clearBatchReading, focusNext]);

  const load = useCallback(async (background = false) => {
    const reply = await listAllInterviews(port, studyId);
    if (reply.status === 'interviews') {
      setLoaded({ status: 'interviews', interviews: [...reply.interviews].sort((a, b) => b.number - a.number) });
      return;
    }
    setLoaded((current) => (background && current.status === 'interviews' ? current : { status: reply.status }));
  }, [port, studyId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Asks the store for the words, a page of interviews at a time, until it has answered for all of them. */
  const search = useCallback(async (asked: string) => {
    const request = ++latest.current;
    setQuery(asked);
    if (!searchesWords(asked)) return setWords({ status: 'none' });
    setWords({ status: 'searching' });
    const said: SearchMatch[] = [];
    let afterNumber: number | undefined;
    do {
      const reply = await port.searchInterviews({ studyId, words: asked, ...(afterNumber === undefined ? {} : { afterNumber }) });
      if (request !== latest.current) return;
      if (reply.status !== 'matches') return setWords({ status: reply.status === 'invalid' ? 'invalid' : 'failed' });
      said.push(...reply.matches);
      afterNumber = reply.next;
    } while (afterNumber !== undefined);
    setWords({ status: 'found', said });
  }, [port, studyId]);

  const clear = () => {
    latest.current += 1;
    setQuery('');
    setWords({ status: 'none' });
    setCleared((count) => count + 1);
  };

  const openImport = () => {
    clearImported();
    clearBatchReading();
    focusNext('file');
    setImporting(true);
  };

  const closeImport = () => {
    focusNext('trigger');
    setImporting(false);
  };

  const mergeImportedInterviews = (completed: readonly ImportCompleted[]) => {
    if (completed.length === 0) return;
    setLoaded((current) => {
      const existing = current.status === 'interviews' ? current.interviews : [];
      const incomingIds = new Set(completed.map((entry) => entry.interview.id));
      const merged = [
        ...completed.map((entry) =>
          entry.reading === 'requested' && entry.interview.readingStatus !== undefined
            ? { ...entry.interview, readingStatus: 'running' as const }
            : entry.interview,
        ),
        ...existing.filter((entry) => !incomingIds.has(entry.id)),
      ].sort((a, b) => b.number - a.number);
      return { status: 'interviews', interviews: merged };
    });
  };

  const handleImported = (completed: ImportCompleted | readonly ImportCompleted[]) => {
    const items = Array.isArray(completed) ? completed : [completed];
    if (items.length === 0) return;
    mergeImportedInterviews(items);
    setImporting(false);
    clearBatchReading();

    if (items.length === 1) {
      const [{ interview, reading }] = items;
      const outcomeWords =
        reading === 'requested'
          ? S.import.importedWithReading(interview.number)
          : reading === 'failed'
            ? S.import.importedReadingFailed(interview.number)
            : reading !== 'none'
              ? S.import.importedReadingLimited(interview.number, reading.retryAfterSeconds)
              : S.import.imported(interview.number);
      sayImported({ words: outcomeWords, number: interview.number });
      return;
    }

    const numbers = items.map((item) => item.interview.number);
    let requestedCount = 0;
    let failedCount = 0;
    let limitedCount = 0;
    let retryAfterSeconds = 0;
    for (const item of items) {
      if (item.reading === 'requested') {
        requestedCount += 1;
      } else if (item.reading === 'failed') {
        failedCount += 1;
      } else if (item.reading !== 'none') {
        limitedCount += 1;
        if (retryAfterSeconds === 0) retryAfterSeconds = item.reading.retryAfterSeconds;
      }
    }

    const outcomeWords =
      limitedCount > 0
        ? S.import.importedBatchReadingLimited(numbers, requestedCount, limitedCount + failedCount, retryAfterSeconds)
        : failedCount > 0
          ? S.import.importedBatchReadingFailed(numbers, requestedCount, failedCount)
          : requestedCount > 0
            ? S.import.importedBatchWithReadings(numbers)
            : S.import.importedBatch(numbers);
    sayImported({ words: outcomeWords, number: null });
  };

  const interviews = loaded.status === 'interviews' ? loaded.interviews : null;
  const readingSummary = useMemo(() => {
    const unread: InterviewListItem[] = [];
    let ready = 0;
    let running = 0;
    let failed = 0;
    let hasStatus = false;
    for (const interview of interviews ?? []) {
      if (interview.readingStatus === undefined) continue;
      hasStatus = true;
      if (interview.readingStatus === 'none') unread.push(interview);
      else if (interview.readingStatus === 'ready') ready += 1;
      else if (interview.readingStatus === 'running') running += 1;
      else if (interview.readingStatus === 'failed') failed += 1;
    }
    return { unread, ready, running, failed, hasStatus };
  }, [interviews]);
  const unreadInterviews = readingSummary.unread;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestUnreadReadings = async () => {
    if (!canWrite || batchReadingProgress !== null || unreadInterviews.length === 0) return;
    const targets = [...unreadInterviews];
    clearImported();
    clearBatchReading();

    let requestedCount = 0;
    let failedCount = 0;
    let limited: { retryAfterSeconds: number; remaining: number } | null = null;
    let held = false;
    let forbidden = false;
    let needReload = false;

    for (let index = 0; index < targets.length; index += 1) {
      if (!mountedRef.current) return;
      const target = targets[index];
      setBatchReadingProgress({ current: index + 1, total: targets.length });

      let idempotencyKey = readingKeysRef.current.get(target.id);
      if (!idempotencyKey) {
        idempotencyKey = crypto.randomUUID();
        readingKeysRef.current.set(target.id, idempotencyKey);
      }

      const reply = await port.requestReading({
        interviewId: target.id,
        expectedGeneration: 0,
        idempotencyKey,
      });
      if (!mountedRef.current) return;

      if (reply.status === 'accepted' || reply.status === 'existing') {
        readingKeysRef.current.delete(target.id);
        requestedCount += 1;
        setLoaded((current) =>
          current.status === 'interviews'
            ? {
                status: 'interviews',
                interviews: current.interviews.map((entry) =>
                  entry.id === target.id ? { ...entry, readingStatus: 'running' } : entry,
                ),
              }
            : current,
        );
        continue;
      }

      if (reply.status === 'limited') {
        limited = {
          retryAfterSeconds: reply.retryAfterSeconds,
          remaining: targets.length - index,
        };
        break;
      }

      if (reply.status === 'held') {
        held = true;
        break;
      }

      if (reply.status === 'forbidden') {
        readingKeysRef.current.delete(target.id);
        forbidden = true;
        break;
      }

      if (reply.status === 'state-changed') {
        readingKeysRef.current.delete(target.id);
        needReload = true;
        continue;
      }

      if (reply.status === 'ambiguous') {
        failedCount += 1;
        needReload = true;
        continue;
      }

      if (reply.status !== 'unavailable') {
        readingKeysRef.current.delete(target.id);
      }
      failedCount += 1;
    }

    if (!mountedRef.current) return;
    setBatchReadingProgress(null);
    if (needReload) void load(true);

    if (forbidden) {
      sayBatchReading({ words: S.list.readingsForbidden, failed: true });
      return;
    }
    if (held) {
      sayBatchReading({ words: S.list.readingsHeld(requestedCount), failed: true });
      return;
    }
    if (limited) {
      sayBatchReading({
        words: S.list.readingsLimited(requestedCount, limited.remaining, limited.retryAfterSeconds),
        failed: true,
      });
      return;
    }
    if (failedCount > 0) {
      sayBatchReading({
        words: S.list.readingsFailed(requestedCount, failedCount),
        failed: true,
      });
      return;
    }
    if (requestedCount > 0) {
      sayBatchReading({
        words: S.list.readingsRequested(requestedCount),
        failed: false,
      });
    }
  };

  const searching = query !== '';
  const matches = useMemo(
    () => (interviews && searching ? searchInterviews(query, interviews, words.status === 'found' ? words.said : null) : null),
    [interviews, searching, query, words],
  );
  const outcome = !matches ? undefined : words.status === 'searching' ? S.list.searching : S.list.matches(matches.length, query);

  const importTrigger = canWrite && interviews !== null && !importing ? (
    <Button ref={importTriggerRef} type="button" variant="text" onClick={openImport}>
      {S.import.open}
    </Button>
  ) : undefined;
  const showBatchReadings = canWrite && (unreadInterviews.length > 0 || batchReadingProgress !== null);

  return (
    <StudyFrame {...frame} actions={interviews && interviews.length > 0 ? importTrigger : undefined}>
      {loaded.status === 'loading' ? null : interviews === null ? (
        <p className="font-sans text-body text-ink-900">
          {S.load[loaded.status as keyof typeof S.load]}{' '}
          <Button variant="text" onClick={() => void load()}>{S.tryAgain}</Button>
        </p>
      ) : (
        <>
          {canWrite && importing ? (
            <ImportInterview
              studyId={studyId}
              defaultLanguage={defaultLanguage}
              port={port}
              fileInputRef={fileInputRef}
              onImported={handleImported}
              onPartialImported={mergeImportedInterviews}
              onAmbiguous={() => void load(true)}
              onCancel={closeImport}
            />
          ) : null}

          {importedOutcome ? (
            <Outcome ref={importedRef} className="mb-6 max-w-measure">
              {importedOutcome.words}
              {importedOutcome.number !== null ? (
                <>
                  {' '}
                  <InlineLink href={`${href}/${importedOutcome.number}`}>
                    {S.import.openInterview(importedOutcome.number)}
                  </InlineLink>
                </>
              ) : null}
            </Outcome>
          ) : null}

          {interviews.length === 0 ? (
            importing ? null : <Empty action={importTrigger}>{S.list.empty}</Empty>
          ) : (
            <>
              <SearchField
                key={cleared}
                label={S.list.search}
                hint={S.list.searchHint}
                onSearch={(asked) => void search(asked)}
                status={outcome}
                className="max-w-measure"
              />
              {words.status === 'failed' ? (
                <p className="mt-2 font-sans text-meta text-ink-900">
                  {S.list.wordsFailed} <Button variant="text" onClick={() => void search(query)}>{S.tryAgain}</Button>
                </p>
              ) : words.status === 'invalid' ? (
                <p className="mt-2 font-sans text-meta text-ink-900">{S.list.wordsTooLong(MAX_SEARCH_CHARS)}</p>
              ) : null}
              {matches ? (
                <>
                  <Button variant="text" className="-ml-1" onClick={clear}>{S.list.clear}</Button>
                  {matches.length > 0 ? (
                    <Register label={S.list.matchesLabel} className="mt-2">
                      {matches.map((match) => <MatchRow key={match.interview.id} match={match} href={`${href}/${match.interview.number}`} />)}
                    </Register>
                  ) : null}
                </>
              ) : (
                <>
                  {batchReadingOutcome ? (
                    <Outcome ref={batchReadingRef} failed={batchReadingOutcome.failed} className="mt-6 max-w-measure">
                      {batchReadingOutcome.words}
                    </Outcome>
                  ) : null}
                  <div className="mt-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                    <p>
                      <Facts
                        items={[
                          S.list.count(interviews.length),
                          ...(readingSummary.hasStatus
                            ? [
                                readingSummary.ready > 0 ? S.list.readyCount(readingSummary.ready) : null,
                                readingSummary.running > 0 ? S.list.runningCount(readingSummary.running) : null,
                                unreadInterviews.length > 0 ? S.list.unreadCount(unreadInterviews.length) : null,
                                readingSummary.failed > 0 ? S.list.failedCount(readingSummary.failed) : null,
                              ]
                            : []),
                        ]}
                      />
                    </p>
                    {showBatchReadings ? (
                      <Button
                        type="button"
                        variant="quiet"
                        pending={
                          batchReadingProgress
                            ? S.list.requestingReadings(batchReadingProgress.current, batchReadingProgress.total)
                            : false
                        }
                        onClick={() => void requestUnreadReadings()}
                      >
                        {S.list.getUnreadReadings(
                          unreadInterviews.length > 0
                            ? unreadInterviews.length
                            : batchReadingProgress?.total ?? 1,
                        )}
                      </Button>
                    ) : null}
                  </div>
                  <Register label={S.list.label} className="mt-2">
                    {interviews.map((interview) => (
                      <RegisterRow
                        key={interview.id}
                        href={`${href}/${interview.number}`}
                        title={S.interview(interview.number)}
                        facts={interviewFacts(interview)}
                      />
                    ))}
                  </Register>
                </>
              )}
            </>
          )}
        </>
      )}
    </StudyFrame>
  );
}

/**
 * One matching interview: the row a register shows, why it matched, and the
 * words that were found, each leading to its turn.
 */
function MatchRow({ match, href }: { match: Match; href: string }) {
  const { interview } = match;
  return (
    <RegisterRow
      href={href}
      title={S.interview(interview.number)}
      facts={[
        ...interviewFacts(interview),
        match.byNumber ? S.list.byNumber : null,
        match.reference ? S.list.byReference(match.reference) : null,
      ]}
    >
      {match.said.length > 0 ? (
        <ul className="mb-3 space-y-1">
          {match.said.map(({ excerpt, turn, role }, index) => (
            <SaidRow key={index} href={`${href}#turn-${turn}`} turn={S.list.said(turn)} speaker={role}>
              {excerpt.cutBefore ? `${S.list.cut} ` : null}{excerpt.before}
              <strong className="font-semibold text-ink-900">{excerpt.found}</strong>
              {excerpt.after}{excerpt.cutAfter ? ` ${S.list.cut}` : null}
            </SaidRow>
          ))}
          {match.timesSaid > match.said.length ? (
            <li className="pl-15 font-sans text-meta text-ink-500">{S.list.more(match.timesSaid - match.said.length)}</li>
          ) : null}
        </ul>
      ) : null}
    </RegisterRow>
  );
}
