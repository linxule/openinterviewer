'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, ConfirmInPlace, Mark, StudyFrame, Transcript, Turn, type StudyFrameProps } from '@/components/ui';
import { Memos } from '@/components/memos/Memos';
import { MarkingTurn } from '@/components/passages/MarkingTurn';
import { PassageIndex } from '@/components/passages/PassageIndex';
import { PassageNote } from '@/components/passages/PassageNote';
import { ReadingSection, type ShownReading } from '@/components/passages/ReadingSection';
import { segments, shownPassages, type PassageDecision } from '@/components/passages/shown';
import { S as P } from '@/components/passages/strings';
import { nearestUnits, units, type Chosen } from '@/components/passages/words';
import { Announcer, useAnnounce } from '@/components/ui';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import type { TranscriptTurn } from '@/lib/reading/locate';
import { positionsOf } from '@/lib/reading/positions';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import { targetKey, type Memo, type Passage, type ResearcherDecision } from '@/lib/reading/types';
import type { InterviewListItem, Transcript as StoredTranscript } from '@/lib/storage/methods';
import { InterviewFacts } from './InterviewFacts';
import { withPeople, type InterviewsPort, type StudyFound } from './port';
import { S } from './strings';
import { V5Synthesis } from './V5Synthesis';

export interface InterviewPageProps {
  /** The study's frame, from the shell: its heading is this interview's, "Interview 12". */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  /** The signed-in person. */
  person: Person;
  /** The study as the shell read it: its current version holds the codebook, and the guide whose profile items name what the interviewer noted. */
  found: StudyFound;
  /** Has the shell read the study again, after a code added here gave it a new version. */
  refresh?: () => void;
  port: InterviewsPort;
  /** The Interviews place's address: interview 12 is `<href>/12`. */
  href: string;
  /** The interview's number in its study, from the address. */
  number: number;
}

type Page =
  | { status: 'loading' }
  | { status: 'found'; interview: InterviewListItem; transcript: StoredTranscript; all: TranscriptTurn[] }
  | { status: 'deleted' }
  | { status: keyof typeof S.load };

interface Marks {
  readings: ShownReading[];
  passages: Passage[];
  decisions: ResearcherDecision[];
}

/** The interview's memos and its passages', read once for the page, with the people they name. */
interface PageMemos {
  memos: Memo[];
  people: Person[];
}

const SECTION = 'max-w-measure';

/** The offsets of the browser's selection inside one answer's words, or null when it is not wholly inside them. */
function selectedIn(words: HTMLElement, selection: Selection): { start: number; end: number } | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!words.contains(range.commonAncestorContainer)) return null;
  let start = Infinity;
  let end = -1;
  for (const piece of words.querySelectorAll<HTMLElement>('[data-offset]')) {
    const node = piece.firstChild;
    if (!node || !range.intersectsNode(node)) continue;
    const length = node.textContent?.length ?? 0;
    const from = range.comparePoint(node, 0) === 0 ? 0 : range.startOffset;
    const to = range.comparePoint(node, length) === 0 ? length : range.endOffset;
    if (from >= to) continue;
    const base = Number(piece.dataset.offset);
    start = Math.min(start, base + from);
    end = Math.max(end, base + to);
  }
  return end > start ? { start, end } : null;
}

/**
 * One interview, read as a document: the participant's words with the
 * question above them, people's marks and the model's suggestions beside the
 * turn they are in, then the passages by code, the model's reading and the
 * memos. Marking needs no reading: every answer has "Mark a passage".
 */
export function InterviewPage(props: InterviewPageProps) {
  return (
    <Announcer>
      <Interview key={props.number} {...props} />
    </Announcer>
  );
}

function Interview({ frame, person, found: { current }, refresh, port, href, number }: InterviewPageProps) {
  const announce = useAnnounce();
  const { studyId } = frame;
  const canWrite = frame.role !== 'read';
  const [page, setPage] = useState<Page>({ status: 'loading' });
  const [numbers, setNumbers] = useState<number[]>([]);
  const [marks, setMarks] = useState<Marks | 'failed' | null>(null);
  const [memos, setMemos] = useState<PageMemos | 'failed' | null>(null);
  // Everyone a reply has named; the person's own new marks carry their own name.
  const [people, setPeople] = useState<Person[]>([person]);
  // Codes added from this page, until the study is read again with them in it.
  const [added, setAdded] = useState<readonly Code[]>([]);
  const [openReading, setOpenReading] = useState<string | null>(null);
  const [marking, setMarking] = useState<{ turn: number; preset: Chosen | null } | null>(null);
  const [picked, setPicked] = useState<{ turn: number; start: number; end: number } | null>(null);
  const [traced, setTraced] = useState<number | null>(null);
  const [message, setMessage] = useState<{ words: string; check?: true } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Where focus goes once the page has drawn what was just done.
  const focusNext = useRef<string | null>(null);

  const interviewId = page.status === 'found' ? page.interview.id : null;

  const loadMarks = useCallback(async (id: string) => {
    const reply = await port.listReadings({ interviewId: id });
    if (reply.status === 'readings') setPeople((known) => withPeople(known, reply.people));
    setMarks(reply.status === 'readings' ? { readings: reply.readings, passages: reply.passages, decisions: reply.decisions } : 'failed');
  }, [port]);

  const loadMemos = useCallback(async (id: string) => {
    const reply = await port.listMemos({ studyId, target: { kind: 'interview', interviewId: id }, withPassages: true });
    setMemos(reply.status === 'memos' ? { memos: reply.memos, people: reply.people } : 'failed');
  }, [port, studyId]);

  const load = useCallback(async () => {
    const [found, list] = await Promise.all([port.readInterview({ studyId, number }), port.listInterviews({ studyId })]);
    if (list.status === 'interviews') setNumbers(list.interviews.map((entry) => entry.number).sort((a, b) => a - b));
    if (found.status !== 'found') return setPage({ status: found.status });
    setPage({ status: 'found', interview: found.interview, transcript: found.transcript, all: positionsOf(found.transcript) });
    await Promise.all([loadMarks(found.interview.id), loadMemos(found.interview.id)]);
  }, [port, studyId, number, loadMarks, loadMemos]);

  useEffect(() => {
    void load();
  }, [load]);

  const show = useCallback((turn: number) => {
    setTraced(turn);
    const target = document.getElementById(`turn-${turn}`);
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, []);

  /** What makes a turn a place an address or a citation can lead to: it takes focus there and draws the trace once. */
  const place = (turn: number) => ({
    id: `turn-${turn}`,
    tabIndex: -1,
    onBlur: () => setTraced((current) => (current === turn ? null : current)),
    traced: traced === turn,
    className: 'outline-offset-4',
  });

  // An address that names a turn opens on it.
  const found = page.status === 'found';
  useEffect(() => {
    const turn = /^#turn-(\d+)$/.exec(window.location.hash)?.[1];
    if (found && turn) show(Number(turn));
  }, [found, show]);

  // Words selected with a pointer in one answer are a shortcut into "Mark a passage" on that answer.
  useEffect(() => {
    if (!canWrite) return;
    let forget: ReturnType<typeof setTimeout> | undefined;
    const onSelection = () => {
      clearTimeout(forget);
      const selection = document.getSelection();
      const words = selection?.anchorNode?.parentElement?.closest<HTMLElement>('[data-turn-words]');
      const offsets = selection && words ? selectedIn(words, selection) : null;
      if (offsets && words) setPicked({ turn: Number(words.dataset.turnWords), ...offsets });
      // Pressing the answer's action is what ends the selection on a phone: it is remembered just long enough for that press.
      else forget = setTimeout(() => setPicked(null), 600);
    };
    document.addEventListener('selectionchange', onSelection);
    return () => {
      clearTimeout(forget);
      document.removeEventListener('selectionchange', onSelection);
    };
  }, [canWrite]);

  // In the commit that drew the change: an effect would run a task later, with focus left on the page meanwhile.
  useLayoutEffect(() => {
    const selector = focusNext.current;
    if (!selector) return;
    const target = rootRef.current?.querySelector<HTMLElement>(selector);
    if (target) {
      focusNext.current = null;
      target.focus();
    }
  });

  const codebook = useMemo(() => {
    const saved = current.protocol.reading.codebook;
    return [...saved, ...added.filter((code) => !saved.some((entry) => entry.id === code.id))];
  }, [current, added]);
  const readings = marks && marks !== 'failed' ? marks.readings : [];
  const finished = readings.filter((reading) => reading.state === 'complete').sort((a, b) => a.generation - b.generation);
  const open = finished.find((reading) => reading.id === openReading) ?? finished[finished.length - 1] ?? null;
  const shown = useMemo(
    () => (marks && marks !== 'failed' ? shownPassages(marks, open?.id ?? null, people, codebook) : []),
    [marks, open?.id, people, codebook],
  );

  const addCode = (code: Code) => {
    setAdded((known) => (known.some((entry) => entry.id === code.id) ? known : [...known, code]));
    refresh?.();
  };

  const onDecision = (decision: PassageDecision, named: readonly Person[] = []) => {
    setPeople((known) => withPeople(known, named));
    setMarks((shownMarks) => (
      shownMarks && shownMarks !== 'failed'
        ? { ...shownMarks, decisions: [...shownMarks.decisions.filter((entry) => targetKey(entry.target) !== targetKey(decision.target)), decision] }
        : shownMarks
    ));
  };

  const onMarked = (passage: Passage, code: Code | null) => {
    setMarks((shownMarks) => (shownMarks && shownMarks !== 'failed' ? { ...shownMarks, passages: [...shownMarks.passages, passage] } : shownMarks));
    setMarking(null);
    setPicked(null);
    focusNext.current = `[data-passage="${passage.id}"]`;
    if (passage.span) announce(P.mark.marked(passage.span.turn, code?.label ?? null));
  };

  const startMarking = (turn: number, text: string) => {
    const preset = picked?.turn === turn ? nearestUnits(units(text), picked.start, picked.end) : null;
    document.getSelection()?.removeAllRanges();
    setPicked(null);
    setMarking({ turn, preset });
  };

  const stopMarking = (turn: number) => {
    focusNext.current = `[data-mark-turn="${turn}"]`;
    setMarking(null);
  };

  const say = (next: { words: string; check?: true }) => {
    setMessage(next);
    announce(next.words);
  };

  const afterDelete = () => {
    focusNext.current = '[data-deleted]';
    setPage({ status: 'deleted' });
    announce(S.page.delete.deleted(number));
  };

  const remove = async (id: string) => {
    const reply = await port.deleteInterview({ interviewId: id });
    if (reply.status === 'deleted') afterDelete();
    else if (reply.status === 'ambiguous') say({ words: S.page.delete.unconfirmed(number), check: true });
    else say({ words: S.page.reply[reply.status] });
  };

  const checkDeleted = async () => {
    const reply = await port.readInterview({ studyId, number });
    if (reply.status === 'not-found') afterDelete();
    else if (reply.status === 'found') say({ words: S.page.delete.notDeleted(number) });
    else say({ words: S.page.reply.unavailable, check: true });
  };

  const position = numbers.indexOf(number);
  const previous = position > 0 ? numbers[position - 1] : null;
  const next = position !== -1 && position < numbers.length - 1 ? numbers[position + 1] : null;
  const neighbour = 'inline-flex min-h-11 items-center px-1 font-sans text-meta text-action underline-offset-4 hover:underline md:min-h-9';

  const stored = page.status === 'found' ? page.transcript : null;
  const language = stored?.kind === 'turns' ? stored.language : stored?.kind === 'v5' ? stored.record.interviewLanguage : undefined;
  const lang = language ? LANGUAGE_TAGS[language] : undefined;
  // A record that cannot be read has no words to mark and nothing for a model to read; its memos stand.
  const readable = stored?.kind !== 'unreadable';
  const located = shown.filter((entry) => entry.passage.span !== null);
  const unlocated = shown.filter((entry) => entry.passage.span === null);

  const note = (entry: (typeof shown)[number]) => (
    <PassageNote
      key={entry.passage.id}
      port={port}
      studyId={studyId}
      person={person}
      people={people}
      memos={memos === 'failed' ? null : memos}
      canWrite={canWrite}
      shown={entry}
      codebook={codebook}
      onCodeAdded={addCode}
      onDecision={onDecision}
      onCheck={() => (interviewId ? loadMarks(interviewId) : Promise.resolve())}
    />
  );

  return (
    <StudyFrame
      {...frame}
      actions={previous !== null || next !== null ? (
        <>
          {previous !== null ? <Link href={`${href}/${previous}`} aria-label={S.page.previousLabel(previous)} className={neighbour}>{S.page.previous}</Link> : null}
          {next !== null ? <Link href={`${href}/${next}`} aria-label={S.page.nextLabel(next)} className={neighbour}>{S.page.next}</Link> : null}
        </>
      ) : undefined}
    >
      <div ref={rootRef}>
        {page.status === 'loading' ? null : page.status === 'deleted' ? (
          <p data-deleted="" tabIndex={-1} className="font-sans text-body text-ink-900">
            {S.page.delete.deleted(number)}{' '}
            <Link href={href} className="text-action underline-offset-4 hover:underline">{S.page.all}</Link>
          </p>
        ) : page.status !== 'found' ? (
          <p className="font-sans text-body text-ink-900">
            {page.status === 'not-found' ? S.page.notFound(number) : S.load[page.status]}{' '}
            {page.status === 'not-found'
              ? <Link href={href} className="text-action underline-offset-4 hover:underline">{S.page.all}</Link>
              : <Button variant="text" onClick={() => void load()}>{S.tryAgain}</Button>}
          </p>
        ) : (
          <>
            <InterviewFacts interview={page.interview} transcript={page.transcript} guide={current.protocol.guide} />
            {page.transcript.kind === 'unreadable' ? <p className="mt-6 max-w-measure font-sans text-body text-ink-900">{S.page.unreadable}</p> : null}
            {marks === 'failed' ? (
              <p className="mt-4 font-sans text-body text-ink-900">
                {S.page.marksFailed} <Button variant="text" onClick={() => void loadMarks(page.interview.id)}>{S.tryAgain}</Button>
              </p>
            ) : null}

            {readable ? (
            <Transcript className="mt-10">
              {page.all.map((entry, index) => {
                const turn = index + 1;
                if (entry.role === 'system') return null;
                if (entry.role === 'interviewer') {
                  return (
                    <Turn key={turn} {...place(turn)} speaker="interviewer" turnIndex={turn} showCoordinate notes={null}>
                      <span lang={lang} className="whitespace-pre-wrap">{entry.text}</span>
                    </Turn>
                  );
                }
                const here = located
                  .filter((shownEntry) => shownEntry.passage.span!.turn === turn)
                  .sort((a, b) => a.passage.span!.start - b.passage.span!.start);
                const notes = here.map(note);
                if (marking?.turn === turn && marks && marks !== 'failed') {
                  return (
                    <MarkingTurn
                      key={turn}
                      port={port}
                      studyId={studyId}
                      interviewId={page.interview.id}
                      person={person}
                      turn={turn}
                      text={entry.text}
                      lang={lang}
                      codebook={codebook}
                      marks={segments(entry.text, turn, here)}
                      preset={marking.preset}
                      notes={notes}
                      onCodeAdded={addCode}
                      onMarked={onMarked}
                      onCancel={() => stopMarking(turn)}
                    />
                  );
                }
                const canMark = canWrite && marks !== null && marks !== 'failed' && entry.text.trim() !== '';
                const selected = picked?.turn === turn;
                return (
                  <Turn
                    key={turn}
                    {...place(turn)}
                    speaker="participant"
                    turnIndex={turn}
                    showCoordinate
                    notes={notes.length > 0 || canMark ? (
                      <>
                        {notes}
                        {canMark ? (
                          <Button
                            variant="text"
                            data-mark-turn={turn}
                            aria-label={selected ? P.mark.openSelectedIn(turn) : P.mark.openIn(turn)}
                            onClick={() => startMarking(turn, entry.text)}
                            className="-ml-1 text-ink-500 hover:text-action focus-visible:text-action"
                          >
                            {selected ? P.mark.openSelected : P.mark.open}
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  >
                    <span data-turn-words={turn} lang={lang} className="whitespace-pre-wrap">
                      {segments(entry.text, turn, here).map((segment) => {
                        const piece = <span key={segment.start} data-offset={segment.start}>{entry.text.slice(segment.start, segment.end)}</span>;
                        return segment.shown ? <Mark key={segment.start} by={segment.shown.by}>{piece}</Mark> : piece;
                      })}
                    </span>
                  </Turn>
                );
              })}
            </Transcript>
            ) : null}

            <div className="mt-14 space-y-10 lg:ml-12">
              <PassageIndex
                shown={located.filter((entry) => !entry.removed)}
                codebook={codebook}
                transcript={page.all}
                number={number}
                onShow={show}
                className={SECTION}
              />
              {readable && marks && marks !== 'failed' ? (
                <ReadingSection
                  port={port}
                  interviewId={page.interview.id}
                  readings={readings}
                  open={open}
                  onOpen={setOpenReading}
                  unlocated={unlocated.length > 0 ? unlocated.map(note) : null}
                  canWrite={canWrite}
                  onReload={() => loadMarks(page.interview.id)}
                  className={SECTION}
                />
              ) : null}
              {page.transcript.kind === 'v5' && page.transcript.record.synthesis ? <V5Synthesis synthesis={page.transcript.record.synthesis} className={SECTION} /> : null}
              {memos === 'failed' ? (
                <p className="font-sans text-body text-ink-900">
                  {S.page.memosFailed} <Button variant="text" onClick={() => void loadMemos(page.interview.id)}>{S.tryAgain}</Button>
                </p>
              ) : memos ? (
                <Memos
                  port={port}
                  studyId={studyId}
                  target={{ kind: 'interview', interviewId: page.interview.id }}
                  person={person}
                  canWrite={canWrite}
                  initial={memos}
                  layout={{ kind: 'section', id: 'memos', title: S.page.memos, className: SECTION }}
                />
              ) : null}
              {canWrite ? (
                <div className={`border-t border-ink-300 pt-7 ${SECTION}`}>
                  {message ? (
                    <p className="mb-3 max-w-measure font-sans text-body text-ink-900">
                      {message.words}{' '}
                      {message.check ? <Button variant="text" onClick={() => void checkDeleted()}>{S.page.check}</Button> : null}
                    </p>
                  ) : null}
                  <ConfirmInPlace
                    trigger={S.page.delete.trigger(number)}
                    question={S.page.delete.question(number)}
                    confirm={S.page.delete.trigger(number)}
                    cancel={S.page.delete.cancel}
                    onConfirm={() => remove(page.interview.id)}
                  >
                    {S.page.delete.consequence}
                  </ConfirmInPlace>
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>
    </StudyFrame>
  );
}
