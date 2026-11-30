'use client';

import { forwardRef, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Mark } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { Segment } from './shown';
import { S } from './strings';
import { sentenceEnd, sentenceStart, type Chosen, type Unit } from './words';

export interface WordPickerProps {
  /** The answer as stored. */
  text: string;
  /** Its words, from `units(text)`. */
  words: readonly Unit[];
  turn: number;
  chosen: Chosen | null;
  onChosen: (chosen: Chosen | null) => void;
  /** The answer cut where its passages start and end, from `segments()`: the marks it already has are drawn under the words. */
  marks: readonly Segment[];
  lang?: string;
}

const range = (a: number, b: number): Chosen => ({ from: Math.min(a, b), to: Math.max(a, b) });

/**
 * The words of one answer as a list to choose a run from: the first word,
 * then the last. One model for every hand: a tap or a click chooses, so does
 * Space on the word the arrow keys reached, and Shift with an arrow key
 * extends as it does in any text. It is a multi-select listbox, so a screen
 * reader says each word and whether it is chosen. The answer keeps its face
 * and its line breaks; nothing here is the platform's text selection.
 */
export const WordPicker = forwardRef<HTMLDivElement, WordPickerProps>(function WordPicker(
  { text, words, turn, chosen, onChosen, marks, lang },
  ref,
) {
  const id = useId();
  const [cursor, setCursor] = useState(chosen?.from ?? 0);
  // The first of two choices, waiting for the second; and where a Shift run started.
  const first = useRef<number | null>(null);
  const shiftFrom = useRef<number | null>(null);
  const drag = useRef<{ from: number; moved: boolean } | null>(null);

  // A long answer runs past the screen: the word the keyboard is on stays in view.
  useEffect(() => {
    document.getElementById(`${id}-${cursor}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, cursor]);

  const choose = (index: number) => {
    onChosen(first.current === null ? { from: index, to: index } : range(first.current, index));
    first.current = first.current === null ? index : null;
    shiftFrom.current = null;
    setCursor(index);
  };

  const extendTo = (index: number) => {
    const atAnEnd = chosen !== null && (cursor === chosen.from || cursor === chosen.to);
    const from = shiftFrom.current ?? first.current ?? (atAnEnd ? (cursor === chosen.from ? chosen.to : chosen.from) : cursor);
    shiftFrom.current = from;
    first.current = null;
    onChosen(range(from, index));
    setCursor(index);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = words.length - 1;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = Math.min(last, cursor + 1);
    else if (event.key === 'ArrowLeft') next = Math.max(0, cursor - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (event.key === 'ArrowDown') {
      const end = sentenceEnd(text, words, cursor);
      // Extending stops at the sentence's last word; moving goes on to the next sentence's first.
      next = event.shiftKey ? (cursor === end ? sentenceEnd(text, words, Math.min(last, end + 1)) : end) : Math.min(last, end + 1);
    } else if (event.key === 'ArrowUp') {
      const start = sentenceStart(text, words, cursor);
      next = cursor === start ? sentenceStart(text, words, Math.max(0, start - 1)) : start;
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      choose(cursor);
      return;
    } else if (event.key === 'a' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      first.current = null;
      shiftFrom.current = null;
      onChosen({ from: 0, to: last });
      return;
    }
    if (next === null) return;
    event.preventDefault();
    if (event.shiftKey) extendTo(next);
    else {
      shiftFrom.current = null;
      setCursor(next);
    }
  };

  const isChosen = (index: number) => chosen !== null && index >= chosen.from && index <= chosen.to;

  /** A stretch of the answer with the marks it already has, as the transcript draws them. */
  const drawn = (from: number, to: number) => marks
    .filter((segment) => segment.start < to && segment.end > from)
    .map((segment) => {
      const start = Math.max(segment.start, from);
      const piece = text.slice(start, Math.min(segment.end, to));
      return segment.shown ? <Mark key={start} by={segment.shown.by}>{piece}</Mark> : piece;
    });

  // A mark as it is drawn: the neighbouring stretches under one passage's line.
  const runs = marks.reduce<{ start: number; end: number; shown: NonNullable<Segment['shown']> }[]>((found, segment) => {
    const last = found[found.length - 1];
    if (!segment.shown) return found;
    if (last && last.shown === segment.shown && last.end === segment.start) last.end = segment.end;
    else found.push({ start: segment.start, end: segment.end, shown: segment.shown });
    return found;
  }, []);
  /** A word as a screen reader says it: the word, and where a mark that is already there starts or ends on it. */
  const spoken = (word: Unit) => [
    text.slice(word.start, word.end),
    ...runs.filter((run) => run.start >= word.start && run.start < word.end).map((run) => S.mark.markStarts(run.shown.by)),
    ...runs.filter((run) => run.end > word.start && run.end <= word.end).map(() => S.mark.markEnds),
  ].join(', ');

  return (
    <div lang={lang}>
      <div
        ref={ref}
        role="listbox"
        aria-multiselectable="true"
        aria-orientation="horizontal"
        aria-label={S.mark.words(turn)}
        aria-describedby={`${id}-hint ${id}-keys`}
        aria-activedescendant={`${id}-${cursor}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="group cursor-pointer select-none whitespace-pre-wrap rounded-xs outline-offset-4"
      >
        {words.length > 0 && words[0].start > 0 ? <span aria-hidden="true">{drawn(0, words[0].start)}</span> : null}
        {words.map((word, index) => (
          // A word holds the space after it, so a mark that runs on through the space is one unbroken line under both.
          <span
            key={word.start}
            id={`${id}-${index}`}
            role="option"
            aria-label={spoken(word)}
            aria-selected={isChosen(index)}
            onPointerDown={(event) => {
              drag.current = event.pointerType === 'mouse' && !event.shiftKey ? { from: index, moved: false } : null;
            }}
            onPointerEnter={(event) => {
              if (!drag.current || event.buttons !== 1 || drag.current.from === index) return;
              drag.current.moved = true;
              first.current = null;
              shiftFrom.current = null;
              onChosen(range(drag.current.from, index));
              setCursor(index);
            }}
            onClick={(event) => {
              // A drag across words has already chosen them.
              if (drag.current?.moved) return;
              if (event.shiftKey) extendTo(index);
              else choose(index);
            }}
            // No padding of its own: Chromium draws no underline under a padded inline box's last space.
            className={cn(
              isChosen(index) && 'mark-choosing',
              index === cursor && 'group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-action',
            )}
          >
            {drawn(word.start, index < words.length - 1 ? words[index + 1].start : text.length)}
          </span>
        ))}
      </div>
      <p id={`${id}-hint`} className="mt-3 font-sans text-meta text-ink-500">{S.mark.hint}</p>
      <p id={`${id}-keys`} className="hidden font-sans text-meta text-ink-500 md:block">{S.mark.keys}</p>
    </div>
  );
});
