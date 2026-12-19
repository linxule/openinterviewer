'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, ConfirmInPlace, InlineLink, Mark, Outcome, StudyFrame, TextLink, Transcript, Turn, useOutcome, type StudyFrameProps } from '@/components/ui';
import { Memos } from '@/components/memos/Memos';
import { MarkingTurn } from '@/components/passages/MarkingTurn';
import { PassageIndex } from '@/components/passages/PassageIndex';
import { PassageNote } from '@/components/passages/PassageNote';
import { ReadingSection, type ShownReading } from '@/components/passages/ReadingSection';
import { segments, shownPassages, type PassageDecision } from '@/components/passages/shown';
import { S as P } from '@/components/passages/strings';
import { nearestUnits, units, type Chosen } from '@/components/passages/words';
import { Announcer, useAnnounce, useFocusNext } from '@/components/ui';
import { cn } from '@/lib/cn';
import { LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { formatRecordingOffset } from '@/lib/import/timestamps';
import type { TranscriptTurn } from '@/lib/reading/locate';
import { selectPinnedReading } from '@/lib/reading/passages';
import { positionsOf, turnOffsetsOf } from '@/lib/reading/positions';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import { targetKey, type Memo, type Passage, type ResearcherDecision } from '@/lib/reading/types';
import type { InterviewListItem, Transcript as StoredTranscript } from '@/lib/storage/methods';
import { InterviewFacts } from './InterviewFacts';
import { listAllInterviews, withPeople, type InterviewsPort, type StudyFound } from './port';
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

/** A stored speaker label when it names more than the turn's generic role. */
function distinctSpeaker(speaker: string | null | undefined, role: 'interviewer' | 'participant'): string | null {
  if (!speaker) return null;
  const trimmed = speaker.trim();
  if (trimmed === '' || trimmed.toLowerCase() === role) return null;
  return trimmed;
}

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
  const [message, setMessage] = useState<{ words: string; failed?: true; check?: true } | null>(null);
  // A recording attached from this computer: it plays here and is stored nowhere.
  const [audio, setAudio] = useState<{ url: string; name: string } | null>(null);
  const [seekTurn, setSeekTurn] = useState<number | null>(null);
  const { said: audioSaid, say: sayAudio, ref: audioSaidRef } = useOutcome<{ words: string }>();
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioPicker = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Where focus goes once the page has drawn what was just done.
  const focusNext = useFocusNext((selector: string) => rootRef.current?.querySelector<HTMLElement>(selector));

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
    const [found, list] = await Promise.all([port.readInterview({ studyId, number }), listAllInterviews(port, studyId)]);
    if (list.status === 'interviews') setNumbers(list.interviews.map((entry) => entry.number).sort((a, b) => a - b));
    if (found.status !== 'found') return setPage({ status: found.status });
    if (found.people.length > 0) setPeople((known) => withPeople(known, found.people));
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
    className: 'group/turn outline-offset-4',
  });

  // An address that names a turn opens on it.
  const found = page.status === 'found';
  useEffect(() => {
    const turn = /^#turn-(\d+)$/.exec(window.location.hash)?.[1];
    if (found && turn) show(Number(turn));
  }, [found, show]);

  // A recording's address is let go when another replaces it, when it is detached and when the page closes.
  useEffect(() => {
    if (!audio) return;
    return () => URL.revokeObjectURL(audio.url);
  }, [audio]);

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

  const codebook = useMemo(() => {
    const saved = current.protocol.reading.codebook;
    return [...saved, ...added.filter((code) => !saved.some((entry) => entry.id === code.id))];
  }, [current, added]);
  const readings = marks && marks !== 'failed' ? marks.readings : [];
  const open = readings.find((reading) => reading.id === openReading && reading.state === 'complete') ?? selectPinnedReading(readings, null);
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
    focusNext(`[data-passage="${passage.id}"]`);
    if (passage.span) announce(P.mark.marked(passage.span.turn, code?.label ?? null));
  };

  const startMarking = (turn: number, text: string) => {
    const preset = picked?.turn === turn ? nearestUnits(units(text), picked.start, picked.end) : null;
    document.getSelection()?.removeAllRanges();
    setPicked(null);
    setMarking({ turn, preset });
  };

  const stopMarking = (turn: number) => {
    focusNext(`[data-mark-turn="${turn}"]`);
    setMarking(null);
  };

  const say = (next: { words: string; failed?: true; check?: true }) => {
    focusNext('[data-said]');
    setMessage(next);
  };

  const afterDelete = () => {
    focusNext('[data-said]');
    setPage({ status: 'deleted' });
  };

  const remove = async (id: string) => {
    const reply = await port.deleteInterview({ interviewId: id });
    if (reply.status === 'deleted') afterDelete();
    else if (reply.status === 'ambiguous') say({ words: S.page.delete.unconfirmed(number), check: true });
    else say({ words: S.page.reply[reply.status], failed: true });
  };

  const checkDeleted = async () => {
    const reply = await port.readInterview({ studyId, number });
    if (reply.status === 'not-found') afterDelete();
    else if (reply.status === 'found') say({ words: S.page.delete.notDeleted(number), failed: true });
    else say({ words: S.page.reply.unavailable, check: true });
  };

  const attachAudio = (file: File) => {
    setSeekTurn(null);
    setAudio({ url: URL.createObjectURL(file), name: file.name });
    sayAudio({ words: S.page.audio.attached(file.name) });
  };

  const detachAudio = () => {
    if (!audio) return;
    setSeekTurn(null);
    setAudio(null);
    sayAudio({ words: S.page.audio.detached(audio.name) });
  };

  /** Plays the recording from where the turn starts. */
  const seek = (turn: number, offsetMs: number) => {
    const player = audioRef.current;
    if (!player) return;
    player.currentTime = offsetMs / 1000;
    setSeekTurn(turn);
    void player.play()?.catch(() => setSeekTurn((current) => (current === turn ? null : current)));
  };

  const position = numbers.indexOf(number);
  const previous = position > 0 ? numbers[position - 1] : null;
  const next = position !== -1 && position < numbers.length - 1 ? numbers[position + 1] : null;

  const stored = page.status === 'found' ? page.transcript : null;
  const offsets = useMemo(() => turnOffsetsOf(stored), [stored]);
  const language = stored?.kind === 'turns' || stored?.kind === 'imported'
    ? stored.language
    : stored?.kind === 'v5'
      ? stored.record.interviewLanguage
      : undefined;
  const lang = language ? LANGUAGE_TAGS[language] : undefined;

  /** Where a turn starts in the recording and, once audio is attached, the action that plays from there. */
  const timing = (turn: number) => {
    const offsetMs = offsets.get(turn);
    if (offsetMs === undefined) return {};
    const timestamp = formatRecordingOffset(offsetMs);
    return audio
      ? { timestamp, onSeekTimestamp: () => seek(turn, offsetMs), seekLabel: S.page.audio.seek(timestamp, turn), seeking: seekTurn === turn }
      : { timestamp };
  };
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
          {previous !== null ? <TextLink href={`${href}/${previous}`} aria-label={S.page.previousLabel(previous)}>{S.page.previous}</TextLink> : null}
          {next !== null ? <TextLink href={`${href}/${next}`} aria-label={S.page.nextLabel(next)}>{S.page.next}</TextLink> : null}
        </>
      ) : undefined}
    >
      <div ref={rootRef}>
        {page.status === 'loading' ? null : page.status === 'deleted' ? (
          <Outcome data-said="">
            {S.page.delete.deleted(number)}{' '}
            <InlineLink href={href}>{S.page.all}</InlineLink>
          </Outcome>
        ) : page.status !== 'found' ? (
          <p className="font-sans text-body text-ink-900">
            {page.status === 'not-found' ? S.page.notFound(number) : S.load[page.status]}{' '}
            {page.status === 'not-found'
              ? <InlineLink href={href}>{S.page.all}</InlineLink>
              : <Button variant="text" onClick={() => void load()}>{S.tryAgain}</Button>}
          </p>
        ) : (
          <>
            <InterviewFacts interview={page.interview} transcript={page.transcript} guide={current.protocol.guide} people={people} />
            {page.transcript.kind === 'unreadable' ? <p className="mt-6 max-w-measure font-sans text-body text-ink-900">{S.page.unreadable}</p> : null}
            {marks === 'failed' ? (
              <p className="mt-4 font-sans text-body text-ink-900">
                {S.page.marksFailed} <Button variant="text" onClick={() => void loadMarks(page.interview.id)}>{S.tryAgain}</Button>
              </p>
            ) : null}

            {offsets.size > 0 ? (
              <div className="mt-8 space-y-3">
                {audio ? (
                  <audio
                    ref={audioRef}
                    controls
                    src={audio.url}
                    aria-label={S.page.audio.label}
                    onPause={() => setSeekTurn(null)}
                    onEnded={() => setSeekTurn(null)}
                    className="w-full max-w-[var(--container-words)]"
                  />
                ) : null}
                <p className="flex flex-wrap items-baseline gap-x-4">
                  <Button variant="text" onClick={() => audioPicker.current?.click()}>{audio ? S.page.audio.replace : S.page.audio.attach}</Button>
                  {audio ? <Button variant="text" onClick={detachAudio}>{S.page.audio.detach}</Button> : null}
                  <input
                    ref={audioPicker}
                    type="file"
                    accept="audio/*"
                    tabIndex={-1}
                    aria-hidden="true"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) attachAudio(file);
                    }}
                  />
                </p>
                {audioSaid ? <Outcome ref={audioSaidRef} className="max-w-measure">{audioSaid.words}</Outcome> : null}
              </div>
            ) : null}

            {readable ? (
            <Transcript className="mt-10">
              {page.all.map((entry, index) => {
                const turn = index + 1;
                if (entry.role === 'system') return null;
                const rawSpeaker = page.transcript.kind === 'imported' ? page.transcript.turns[index]?.speaker : null;
                const namedSpeaker = distinctSpeaker(rawSpeaker, entry.role);
                const speakerLabel = namedSpeaker ? S.importedRecord.speakerLabel(entry.role, namedSpeaker) : undefined;
                if (entry.role === 'interviewer') {
                  return (
                    <Turn
                      key={turn}
                      {...place(turn)}
                      speaker="interviewer"
                      speakerLabel={speakerLabel}
                      turnIndex={turn}
                      showCoordinate
                      {...timing(turn)}
                      notes={null}
                    >
                      <span lang={lang} className="whitespace-pre-wrap">{entry.text}</span>
                      {namedSpeaker ? (
                        <span aria-hidden="true" className="mt-1 block font-sans text-meta font-normal text-ink-500">
                          {namedSpeaker}
                        </span>
                      ) : null}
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
                      {...timing(turn)}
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
                    speakerLabel={speakerLabel}
                    turnIndex={turn}
                    showCoordinate
                    {...timing(turn)}
                    notes={notes.length > 0 || canMark ? (
                      <>
                        {notes}
                        {canMark ? (
                          <Button
                            variant="text"
                            data-mark-turn={turn}
                            aria-label={selected ? P.mark.openSelectedIn(turn) : P.mark.openIn(turn)}
                            onClick={() => startMarking(turn, entry.text)}
                            className={cn(
                              '-ml-1',
                              !selected && '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/turn:opacity-100 focus-visible:opacity-100 group-focus-within/turn:opacity-100 transition-opacity',
                            )}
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
                    {namedSpeaker ? (
                      <span aria-hidden="true" className="mt-1 block font-sans text-meta font-normal text-ink-500">
                        {namedSpeaker}
                      </span>
                    ) : null}
                  </Turn>
                );
              })}
            </Transcript>
            ) : null}

            {/* On a wide screen the sections stand on the column of the words, past the turn coordinates. */}
            <div className="mt-14 space-y-10 lg:ml-turn">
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
                  studyModel={current.protocol.models.reading}
                  passages={marks.passages}
                  codebook={codebook}
                  lang={lang}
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
                <div className={`pt-7 ${SECTION}`}>
                  {message ? (
                    <Outcome data-said="" failed={message.failed} className="mb-3 max-w-measure">
                      {message.words}{' '}
                      {message.check ? <Button variant="text" onClick={() => void checkDeleted()}>{S.page.check}</Button> : null}
                    </Outcome>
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
