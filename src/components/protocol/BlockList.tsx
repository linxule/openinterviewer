'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { S } from './strings';
import { useAnnounce } from './Announcer';

export interface BlockListProps<T> {
  /** Unique on the page; names the list's elements. */
  name: string;
  label: string;
  items: readonly T[];
  onChange: (next: T[]) => void;
  canEdit: boolean;
  /** The open row; at most one row on the page has controls. */
  active: number | null;
  onActive: (index: number | null) => void;
  /** How a row is named in controls and announcements, e.g. "consent block 3". */
  describe: (item: T, index: number) => string;
  renderView: (item: T, index: number) => ReactNode;
  renderEditor: (row: { item: T; index: number; update: (next: T) => void }) => ReactNode;
  /** Moves a row to another section in one action; the parent places it there. */
  transfer?: { label: string; onTransfer: (index: number) => void };
  /** False when the list must keep the rows it has, such as a study's last language. */
  canRemove?: boolean;
}

type FocusTarget = 'open' | 'row' | 'up' | 'down' | 'field' | 'undo';

let nextKey = 0;
const newKey = () => `row-${++nextKey}`;

/**
 * The one ordered-list editor: every row shows its words; the open row has a
 * field and its controls. Moving keeps focus on the moved row and announces
 * where it went; a removed row can be brought back with Undo until the next
 * change to the list. There is no dragging: buttons work the same for
 * keyboard, touch and screen readers.
 */
export function BlockList<T>({
  name,
  label,
  items,
  onChange,
  canEdit,
  active,
  onActive,
  describe,
  renderView,
  renderEditor,
  transfer,
  canRemove = true,
}: BlockListProps<T>) {
  const announce = useAnnounce();
  const root = useRef<HTMLOListElement>(null);
  // React keys follow a row through moves, so an open editor keeps its element.
  // A list replaced from outside (paste, a restored draft) gets new keys.
  const [tracked, setTracked] = useState(() => ({ items, keys: items.map(newKey) }));
  let keys = tracked.keys;
  if (items !== tracked.items) {
    keys = items.map(newKey);
    setTracked({ items, keys });
  }
  const [removed, setRemoved] = useState<{ item: T; index: number; key: string; after: readonly T[] } | null>(null);
  const undoable = removed !== null && removed.after === items ? removed : null;

  const pendingFocus = useRef<{ index: number; target: FocusTarget } | null>(null);
  const previousActive = useRef<number | null>(active);

  useEffect(() => {
    const list = root.current?.parentElement;
    const find = (index: number, target: FocusTarget) =>
      target === 'undo'
        ? list?.querySelector<HTMLElement>(`[data-undo="${name}"]`)
        : list?.querySelector<HTMLElement>(`[data-list="${name}"] > li[data-index="${index}"] [data-focus="${target}"]`);
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (pending) {
      (find(pending.index, pending.target) ?? find(pending.index, 'row'))?.focus();
    } else if (active !== null && active !== previousActive.current) {
      const region = find(active, 'field');
      (region?.querySelector<HTMLElement>('input, textarea, select') ?? find(active, 'row'))?.focus();
    }
    previousActive.current = active;
  });

  const emit = (next: T[], nextKeys: string[]) => {
    setTracked({ items: next, keys: nextKeys });
    onChange(next);
  };

  const move = (index: number, to: number) => {
    const next = [...items];
    const nextKeys = [...keys];
    [next[index], next[to]] = [next[to], next[index]];
    [nextKeys[index], nextKeys[to]] = [nextKeys[to], nextKeys[index]];
    const control = to < index ? 'up' : 'down';
    const stillThere = control === 'up' ? to > 0 : to < next.length - 1;
    pendingFocus.current = { index: to, target: stillThere ? control : 'row' };
    emit(next, nextKeys);
    onActive(to);
    announce(S.list.moved(to, next.length));
  };

  const remove = (index: number) => {
    const what = describe(items[index], index);
    const next = items.filter((_, i) => i !== index);
    const nextKeys = keys.filter((_, i) => i !== index);
    setRemoved({ item: items[index], index, key: keys[index], after: next });
    pendingFocus.current = next.length === 0
      ? { index: 0, target: 'undo' }
      : { index: Math.min(index, next.length - 1), target: 'open' };
    emit(next, nextKeys);
    onActive(null);
    announce(S.list.removedAnnounce(what));
  };

  const undo = () => {
    if (!undoable) return;
    const next = [...items];
    const nextKeys = [...keys];
    next.splice(undoable.index, 0, undoable.item);
    nextKeys.splice(undoable.index, 0, undoable.key);
    setRemoved(null);
    pendingFocus.current = { index: undoable.index, target: 'open' };
    emit(next, nextKeys);
    announce(S.list.restored);
  };

  const update = (index: number, item: T) => {
    const next = [...items];
    next[index] = item;
    emit(next, keys);
  };

  const close = (index: number) => {
    pendingFocus.current = { index, target: 'open' };
    onActive(null);
  };

  const undoLine = (what: string) => (
    <p className="flex flex-wrap items-baseline gap-x-3 py-2 font-sans text-[13px] leading-[20px] text-ink-500">
      <span>{S.list.removed(what)}</span>
      <button type="button" data-undo={name} onClick={undo} className="min-h-11 font-medium text-action underline underline-offset-2 sm:min-h-0">
        {S.actions.undo}
      </button>
    </p>
  );
  const undoWhat = undoable ? describe(undoable.item, undoable.index) : '';

  return (
    <>
      <ol ref={root} data-list={name} aria-label={label} className="border-t border-ink-300">
        {items.map((item, index) => {
          const key = keys[index];
          const open = canEdit && active === index;
          const what = describe(item, index);
          const position = (
            <span
              data-focus="row"
              tabIndex={-1}
              className="w-7 shrink-0 pt-[2px] font-sans text-[13px] leading-[20px] tabular-nums text-ink-500 outline-none"
            >
              {index + 1}
            </span>
          );
          return (
            <Fragment key={key}>
              <li data-index={index} className={cn('border-b border-ink-300', open && 'bg-paper-1')}>
                {undoable && undoable.index === index ? undoLine(undoWhat) : null}
                {!canEdit ? (
                  <div className="flex gap-2 py-3">{position}<div className="min-w-0 flex-1">{renderView(item, index)}</div></div>
                ) : !open ? (
                  <button
                    type="button"
                    data-focus="open"
                    aria-expanded={false}
                    onClick={() => onActive(index)}
                    className="flex w-full gap-2 py-3 text-left transition-colors hover:bg-paper-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-action"
                  >
                    <span aria-hidden="true" className="w-7 shrink-0 pt-[2px] font-sans text-[13px] leading-[20px] tabular-nums text-ink-500">{index + 1}</span>
                    <span className="min-w-0 flex-1">{renderView(item, index)}</span>
                  </button>
                ) : (
                  <div role="group" aria-label={what} className="flex gap-2 py-3 pr-2">
                    {position}
                    <div className="min-w-0 flex-1 space-y-3">
                      <div data-focus="field">{renderEditor({ item, index, update: (next) => update(index, next) })}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        {index > 0 ? (
                          <ControlButton focus="up" label={S.list.moveControl('up', what)} onClick={() => move(index, index - 1)}>{S.actions.moveUp}</ControlButton>
                        ) : null}
                        {index < items.length - 1 ? (
                          <ControlButton focus="down" label={S.list.moveControl('down', what)} onClick={() => move(index, index + 1)}>{S.actions.moveDown}</ControlButton>
                        ) : null}
                        {canRemove ? (
                          <ControlButton label={S.list.removeControl(what)} onClick={() => remove(index)}>{S.actions.remove}</ControlButton>
                        ) : null}
                        {transfer ? (
                          <ControlButton
                            label={`${transfer.label}, ${what}`}
                            onClick={() => {
                              pendingFocus.current = { index: Math.min(index, items.length - 2), target: 'open' };
                              onActive(null);
                              transfer.onTransfer(index);
                            }}
                          >
                            {transfer.label}
                          </ControlButton>
                        ) : null}
                        <ControlButton className="ml-auto" onClick={() => close(index)}>{S.actions.done}</ControlButton>
                      </div>
                    </div>
                  </div>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
      {undoable && undoable.index >= items.length ? undoLine(undoWhat) : null}
    </>
  );
}

function ControlButton({ focus, label, className, onClick, children }: {
  focus?: FocusTarget;
  label?: string;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-focus={focus}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'min-h-11 rounded-sm border border-ink-300 px-3 font-sans text-[13px] font-medium text-ink-900 transition-colors hover:bg-paper-2 sm:min-h-8',
        className,
      )}
    >
      {children}
    </button>
  );
}
