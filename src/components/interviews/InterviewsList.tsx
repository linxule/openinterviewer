'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Empty,
  ENDING_WORDS,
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
  ];
}

/**
 * The Interviews place: every kept interview as a row that is a link, newest
 * first, transcript import for people who can edit, and one search for a
 * number, a participant's reference or words that were said. Search shows
 * every match and never opens one by itself.
 */
export function InterviewsList({ frame, port, href, defaultLanguage = DEFAULT_INTERVIEW_LANGUAGE }: InterviewsListProps) {
  const { studyId } = frame;
  const canWrite = frame.role !== 'read';
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState('');
  const [words, setWords] = useState<Words>({ status: 'none' });
  // Clearing the search empties the field, which keeps its own text.
  const [cleared, setCleared] = useState(0);
  const latest = useRef(0);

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
        ...completed.map((entry) => entry.interview),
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
                  <p className="mt-6 font-sans text-meta text-ink-500">{S.list.count(interviews.length)}</p>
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
