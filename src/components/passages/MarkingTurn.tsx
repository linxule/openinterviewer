'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Label, Outcome, Turn, Verbatim, useFocusNext, type TurnProps } from '@/components/ui';
import type { PassagesPort } from '@/components/interviews/port';
import { useAnnounce } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import type { PersonPassage } from '@/lib/reading/passages';
import type { Passage } from '@/lib/reading/types';
import { CodeChoice, matchCode } from './CodeChoice';
import type { Segment } from './shown';
import { S } from './strings';
import { WordPicker } from './WordPicker';
import { chosenSpan, units, type Chosen } from './words';

/** Where the turn is in the recording stays under its coordinate while a passage is marked. */
export interface MarkingTurnProps extends Pick<TurnProps, 'timestamp' | 'onSeekTimestamp' | 'seekLabel' | 'seeking'> {
  port: Pick<PassagesPort, 'addPassage' | 'addCode' | 'listReadings'>;
  studyId: string;
  interviewId: string;
  /** The signed-in person: a check after an unconfirmed reply looks for their passage. */
  person: Person;
  turn: number;
  /** The answer as stored. */
  text: string;
  lang?: string;
  codebook: readonly Code[];
  /** The answer cut where the passages it already has start and end. */
  marks: readonly Segment[];
  /** Words already chosen with the pointer in the transcript. */
  preset: Chosen | null;
  /** The notes this turn already has; they stay beside it while a passage is marked. */
  notes: ReactNode;
  onCodeAdded: (code: Code) => void;
  onMarked: (passage: Passage, code: Code | null) => void;
  onCancel: () => void;
}

const HEARD_AFTER_MS = 350;

/**
 * "Mark a passage" on one answer. The answer's words open in place as a list
 * to choose a run from; the chosen words are shown, and spoken once the
 * choice rests, before a code is given. The passage is stored by its offsets
 * in the turn, so a phrase said twice lands where it was chosen.
 */
export function MarkingTurn({
  port, studyId, interviewId, person, turn, text, lang, codebook, marks, preset, notes, onCodeAdded, onMarked, onCancel,
  timestamp, onSeekTimestamp, seekLabel, seeking,
}: MarkingTurnProps) {
  const announce = useAnnounce();
  const words = useMemo(() => units(text), [text]);
  const [chosen, setChosen] = useState<Chosen | null>(preset);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ words: string; failed?: true; check?: true } | null>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  const focusSaid = useFocusNext((_: 'said') => saidRef.current);
  const pickerRef = useRef<HTMLDivElement>(null);

  const span = chosen ? { turn, ...chosenSpan(words, chosen) } : null;
  const chosenWords = span ? text.slice(span.start, span.end) : null;

  useLayoutEffect(() => {
    pickerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (chosenWords === null) return;
    const timer = setTimeout(() => announce(S.mark.heard(chosenWords)), HEARD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [announce, chosenWords]);

  const say = (next: { words: string; failed?: true; check?: true }) => {
    setMessage(next);
    focusSaid('said');
  };

  const submit = async () => {
    if (!span) return;
    setBusy(true);
    setMessage(null);
    const label = code.trim();
    let given = label ? matchCode(codebook, label) : null;
    if (label && !given) {
      const reply = await port.addCode({ studyId, label });
      if (reply.status === 'added' || reply.status === 'exists') {
        given = reply.code;
        onCodeAdded(reply.code);
      } else {
        setBusy(false);
        return say(reply.status === 'ambiguous' ? { words: S.mark.codeUnconfirmed(label) } : { words: S.reply[reply.status], failed: true });
      }
    }
    const reply = await port.addPassage({ interviewId, span, code: given ? { codeId: given.id } : null });
    setBusy(false);
    if (reply.status === 'added') onMarked(reply.passage, given);
    else if (reply.status === 'bad-span') say({ words: S.mark.badSpan, failed: true });
    else if (reply.status === 'ambiguous') say({ words: S.mark.unconfirmed, check: true });
    else say({ words: S.reply[reply.status], failed: true });
  };

  /** After a reply that may or may not have been stored: look for this person's passage at these offsets. */
  const check = async () => {
    if (!span) return;
    const reply = await port.listReadings({ interviewId });
    if (reply.status !== 'readings') return say({ words: S.reply.unavailable, check: true });
    const stored = reply.passages.find((passage): passage is PersonPassage => (
      passage.source === 'person' && passage.by === person.id
      && passage.span.turn === span.turn && passage.span.start === span.start && passage.span.end === span.end
    ));
    if (!stored) return say({ words: S.mark.notMarked, failed: true });
    const codeId = stored.code?.codeId;
    onMarked(stored, codebook.find((entry) => entry.id === codeId) ?? null);
  };

  return (
    <Turn
      speaker="participant"
      turnIndex={turn}
      showCoordinate
      timestamp={timestamp}
      onSeekTimestamp={onSeekTimestamp}
      seekLabel={seekLabel}
      seeking={seeking}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation();
          onCancel();
        }
      }}
      notes={
        <>
          <div role="group" aria-label={S.mark.openIn(turn)} className="space-y-4 border-l-[6px] border-ink-900 pl-3 font-sans">
            <div>
              <Label>{S.mark.chosen}</Label>
              {chosenWords === null ? (
                <p className="mt-1 text-body text-ink-500">{S.mark.none}</p>
              ) : (
                <Verbatim size="prose" lang={lang} hang className="mt-1 text-ink-900">{S.mark.shown(chosenWords)}</Verbatim>
              )}
              <Button variant="text" className="-ml-1" onClick={() => setChosen({ from: 0, to: words.length - 1 })}>{S.mark.whole}</Button>
            </div>
            <CodeChoice codebook={codebook} value={code} onChange={setCode} onEnter={() => { if (!busy) void submit(); }} />
            {message ? (
              <Outcome ref={saidRef} size="meta" failed={message.failed}>
                {message.words}{' '}
                {message.check ? <Button variant="text" onClick={() => void check()}>{S.check}</Button> : null}
              </Outcome>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={span === null} pending={busy && S.mark.marking} onClick={() => void submit()}>
                {S.mark.submit}
              </Button>
              <Button disabled={busy} onClick={onCancel}>{S.mark.cancel}</Button>
            </div>
          </div>
          {notes}
        </>
      }
    >
      <WordPicker ref={pickerRef} text={text} words={words} turn={turn} chosen={chosen} onChosen={setChosen} marks={marks} lang={lang} />
    </Turn>
  );
}
