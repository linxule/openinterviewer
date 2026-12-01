'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Coordinate, Empty, ENDING_WORDS, Facts, Register, RegisterRow, SearchField, StudyFrame, Time, Verbatim, type StudyFrameProps } from '@/components/ui';
import type { InterviewListItem, SearchMatch } from '@/lib/storage/methods';
import { MAX_SEARCH_CHARS } from '@/lib/reading/locate';
import { listAllInterviews, type InterviewsPort } from './port';
import { searchInterviews, searchesWords, type Match } from './search';
import { S } from './strings';

export interface InterviewsListProps {
  /** The study's frame, from the shell. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  port: Pick<InterviewsPort, 'listInterviews' | 'searchInterviews'>;
  /** This place's address: interview 12 is `<href>/12`, its turn 4 `<href>/12#turn-4`. */
  href: string;
}

type Loaded = { status: 'loading' } | { status: 'interviews'; interviews: InterviewListItem[] } | { status: keyof typeof S.load };
/** What the store found for the words searched for: every place they were said. */
type Words = { status: 'none' | 'searching' | 'failed' | 'invalid' } | { status: 'found'; said: SearchMatch[] };

/** How an interview ended, in the agreed words; a 5.x record does not say. */
export function endingWords(interview: InterviewListItem): string {
  return interview.ended ? ENDING_WORDS[interview.ended.how] : S.endingUnknown;
}

/**
 * The Interviews place: every kept interview as a row that is a link, newest
 * first, and one search for a number, a participant's reference or words
 * that were said. Search shows every match and never opens one by itself.
 */
export function InterviewsList({ frame, port, href }: InterviewsListProps) {
  const { studyId } = frame;
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [query, setQuery] = useState('');
  const [words, setWords] = useState<Words>({ status: 'none' });
  // Clearing the search empties the field, which keeps its own text.
  const [cleared, setCleared] = useState(0);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const reply = await listAllInterviews(port, studyId);
    setLoaded(reply.status === 'interviews'
      ? { status: 'interviews', interviews: [...reply.interviews].sort((a, b) => b.number - a.number) }
      : { status: reply.status });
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

  const interviews = loaded.status === 'interviews' ? loaded.interviews : null;
  const searching = query !== '';
  const matches = useMemo(
    () => (interviews && searching ? searchInterviews(query, interviews, words.status === 'found' ? words.said : null) : null),
    [interviews, searching, query, words],
  );
  const outcome = !matches ? undefined : words.status === 'searching' ? S.list.searching : S.list.matches(matches.length, query);

  return (
    <StudyFrame {...frame}>
      {loaded.status === 'loading' ? null : interviews === null ? (
        <p className="font-sans text-body text-ink-900">
          {S.load[loaded.status as keyof typeof S.load]}{' '}
          <Button variant="text" onClick={() => void load()}>{S.tryAgain}</Button>
        </p>
      ) : interviews.length === 0 ? (
        <Empty>{S.list.empty}</Empty>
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
                <ul aria-label={S.list.matchesLabel} className="mt-2 border-t border-ink-300">
                  {matches.map((match) => <MatchRow key={match.interview.id} match={match} href={`${href}/${match.interview.number}`} />)}
                </ul>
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
                    facts={[<Time key="at" at={interview.completedAt} />, endingWords(interview)]}
                  />
                ))}
              </Register>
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
    <li className="border-b border-ink-200 py-3 font-sans">
      <Link href={href} className="group flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
        <span className="text-body font-medium text-ink-900 group-hover:text-action">{S.interview(interview.number)}</span>
        <Facts
          items={[
            <Time key="at" at={interview.completedAt} />,
            endingWords(interview),
            match.byNumber ? S.list.byNumber : null,
            match.reference ? S.list.byReference(match.reference) : null,
          ]}
        />
      </Link>
      {match.said.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {match.said.map((found, index) => {
            const { excerpt } = found;
            const words = (
              <>
                {excerpt.cutBefore ? `${S.list.cut} ` : null}{excerpt.before}
                <strong className="font-semibold text-ink-900 group-hover/said:text-action">{excerpt.found}</strong>
                {excerpt.after}{excerpt.cutAfter ? ` ${S.list.cut}` : null}
              </>
            );
            return (
              <li key={index}>
                <Link href={`${href}#turn-${found.turn}`} className="group/said grid grid-cols-[3rem_minmax(0,1fr)] items-baseline">
                  <Coordinate>{S.list.said(found.turn)}</Coordinate>
                  {/* A participant's words keep their voice; an interviewer's are the interface's. */}
                  {found.role === 'participant' ? (
                    <Verbatim as="span" size="prose" className="max-w-measure text-ink-700 group-hover/said:text-action">{words}</Verbatim>
                  ) : (
                    <span className="max-w-measure text-body text-ink-500 group-hover/said:text-action">{words}</span>
                  )}
                </Link>
              </li>
            );
          })}
          {match.timesSaid > match.said.length ? (
            <li className="pl-12 text-meta text-ink-500">{S.list.more(match.timesSaid - match.said.length)}</li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
