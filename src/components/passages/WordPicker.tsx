'use client';

import { forwardRef, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';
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
  { text, words, turn, chosen, onChosen, lang },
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
        {words.map((word, index) => (
          <span key={word.start}>
            {index > 0 ? (
              <span aria-hidden="true" className={cn('py-0.5', isChosen(index) && isChosen(index - 1) && 'bg-action/15')}>
                {text.slice(words[index - 1].end, word.start)}
              </span>
            ) : null}
            <span
              id={`${id}-${index}`}
              role="option"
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
              className={cn(
                'py-0.5',
                isChosen(index) && 'bg-action/15',
                index === cursor && 'group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-action',
              )}
            >
              {text.slice(word.start, word.end)}
            </span>
          </span>
        ))}
      </div>
      <p id={`${id}-hint`} className="mt-3 font-sans text-meta text-ink-500">{S.mark.hint}</p>
      <p id={`${id}-keys`} className="hidden font-sans text-meta text-ink-500 md:block">{S.mark.keys}</p>
    </div>
  );
});
