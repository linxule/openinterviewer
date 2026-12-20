'use client';

import { useRef, useState, type ReactNode } from 'react';
import { BlockList as BlockChrome, Button, useAnnounce, useFocusNext } from '@/components/ui';
import { S } from './strings';

export interface BlockListProps<T> {
  /** Unique on the page; names the list's elements. */
  name: string;
  label: string;
  items: readonly T[];
  onChange: (next: T[]) => void;
  canEdit: boolean;
  /** Stable item key when items carry their own identity across insertions (e.g. guide item id). */
  getKey?: (item: T, index: number) => string;
  /** How a row is named in controls and announcements, e.g. "consent block 3". */
  describe: (item: T, index: number) => string;
  /** Read-only view rendered when `canEdit` is false (Law 6). */
  renderView: (item: T, index: number) => ReactNode;
  /** Direct inline editor rendered in place when `canEdit` is true (Law 7). */
  renderEditor: (row: {
    item: T;
    index: number;
    focused: boolean;
    update: (next: T) => void;
  }) => ReactNode;
  /** Optional inline controls rendered beside Move up / Move down / Remove for the active row. */
  renderControls?: (row: {
    item: T;
    index: number;
    update: (next: T) => void;
  }) => ReactNode;
  /** Moves a row to another section in one action; the parent places it there. */
  transfer?: { label: string; onTransfer: (index: number) => void };
  /** Schedules synchronous focus when transferring the sole remaining item empties this list. */
  onEmptyFocus?: () => void;
  /** False when the list must keep the rows it has, such as a study's last language. */
  canRemove?: boolean;
  /** Keep row controls visible on every row (for non-input rows such as offered languages). */
  alwaysShowControls?: boolean;
}

type FocusRequest =
  | { kind: 'control'; index: number; target: 'up' | 'down' }
  | { kind: 'entry'; index: number }
  | { kind: 'undo' };

let nextKey = 0;
const newKey = () => `row-${++nextKey}`;

function findRowEntry(list: HTMLElement | null, index: number): HTMLElement | null {
  const row = list?.querySelector<HTMLElement>(`li[data-index="${index}"]`);
  if (!row) return null;
  return (
    row.querySelector<HTMLElement>('[data-focus="field"] input, [data-focus="field"] textarea, [data-focus="field"] select')
    ?? row.querySelector<HTMLElement>('button')
    ?? row.querySelector<HTMLElement>('[data-focus="row"]')
  );
}

/**
 * Direct ordered-list editor (`SYSTEM.md` Law 6 & Law 7): when `canEdit` is
 * true, every row is directly editable in place with zero nested `Change` or
 * `Done` buttons, and `Move up · Move down · Remove` appear for the focused
 * row. When `canEdit` is false, rows render as read-only prose with zero
 * controls. Moving and removing preserve deterministic keyboard focus via
 * `useFocusNext` and offer one-step `Undo`.
 */
export function BlockList<T>({
  name,
  label,
  items,
  onChange,
  canEdit,
  getKey,
  describe,
  renderView,
  renderEditor,
  renderControls,
  transfer,
  onEmptyFocus,
  canRemove = true,
  alwaysShowControls = false,
}: BlockListProps<T>) {
  const announce = useAnnounce();
  const root = useRef<HTMLDivElement>(null);
  const pointerInControls = useRef(false);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  // Generated keys follow positional rows through moves and edits when items lack an explicit id.
  const [tracked, setTracked] = useState(() => ({ items, keys: items.map(newKey) }));
  let keys = tracked.keys;
  if (!getKey && items !== tracked.items) {
    keys = items.map(newKey);
    setTracked({ items, keys });
  }

  const [removed, setRemoved] = useState<{ item: T; index: number; key: string; after: readonly T[] } | null>(null);
  const undoable = removed !== null && removed.after === items ? removed : null;

  const focusNext = useFocusNext<FocusRequest>((request) => {
    const list = root.current;
    if (!list) return null;
    if (request.kind === 'undo') {
      return list.querySelector<HTMLElement>('[data-focus="undo"]');
    }
    if (request.kind === 'control') {
      return (
        list.querySelector<HTMLElement>(`li[data-index="${request.index}"] [data-focus="${request.target}"]`)
        ?? findRowEntry(list, request.index)
      );
    }
    return findRowEntry(list, request.index) ?? list.querySelector<HTMLElement>('[data-focus="undo"]');
  });

  const emit = (next: T[], nextKeys: string[]) => {
    if (!getKey) {
      setTracked({ items: next, keys: nextKeys });
    }
    onChange(next);
  };

  const move = (index: number, to: number) => {
    const next = [...items];
    const nextKeys = [...keys];
    [next[index], next[to]] = [next[to], next[index]];
    if (!getKey) {
      [nextKeys[index], nextKeys[to]] = [nextKeys[to], nextKeys[index]];
    }
    const control = to < index ? 'up' : 'down';
    const stillThere = control === 'up' ? to > 0 : to < next.length - 1;
    setFocusedIndex(to);
    focusNext(stillThere ? { kind: 'control', index: to, target: control } : { kind: 'entry', index: to });
    emit(next, nextKeys);
    announce(S.list.moved(to, next.length));
  };

  const remove = (index: number) => {
    const what = describe(items[index], index);
    const next = items.filter((_, i) => i !== index);
    const nextKeys = getKey ? [] : keys.filter((_, i) => i !== index);
    const rowKey = getKey ? getKey(items[index], index) : keys[index];
    setRemoved({ item: items[index], index, key: rowKey, after: next });
    if (next.length === 0) {
      setFocusedIndex(null);
      focusNext({ kind: 'undo' });
    } else {
      const targetIndex = Math.min(index, next.length - 1);
      setFocusedIndex(targetIndex);
      focusNext({ kind: 'entry', index: targetIndex });
    }
    emit(next, nextKeys);
    announce(S.list.removedAnnounce(what));
  };

  const undo = () => {
    if (!undoable) return;
    const next = [...items];
    const nextKeys = [...keys];
    next.splice(undoable.index, 0, undoable.item);
    if (!getKey) {
      nextKeys.splice(undoable.index, 0, undoable.key);
    }
    const restoredIndex = undoable.index;
    setRemoved(null);
    setFocusedIndex(restoredIndex);
    focusNext({ kind: 'entry', index: restoredIndex });
    emit(next, nextKeys);
    announce(S.list.restored);
  };

  const update = (index: number, item: T) => {
    setFocusedIndex(index);
    const next = [...items];
    next[index] = item;
    emit(next, keys);
  };

  return (
    <div ref={root} data-list={name}>
      <BlockChrome label={label}>
        {items.map((item, index) => {
          const rowKey = getKey ? getKey(item, index) : keys[index];
          if (!canEdit) {
            return (
              <li key={rowKey} data-index={index} className="flex gap-2 py-3">
                <span className="w-7 shrink-0 pt-px font-sans text-body font-bold tabular-nums text-ink-900">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">{renderView(item, index)}</div>
              </li>
            );
          }

          const focused = focusedIndex === index;
          const showControls = alwaysShowControls || focused;
          const what = describe(item, index);
          const extra = showControls ? renderControls?.({ item, index, update: (next) => update(index, next) }) : null;
          const hasRowActions = index > 0 || index < items.length - 1 || canRemove || Boolean(transfer) || Boolean(extra);

          return (
            <li
              key={rowKey}
              data-index={index}
              onFocusCapture={() => setFocusedIndex(index)}
              onBlurCapture={(event) => {
                const nextTarget = event.relatedTarget as Node | null;
                if (nextTarget && event.currentTarget.contains(nextTarget)) return;
                if (!nextTarget && pointerInControls.current) return;
                setFocusedIndex((current) => (current === index ? null : current));
              }}
              className="border-l-2 border-transparent py-2.5 pl-3 transition-colors focus-within:border-l-[6px] focus-within:border-ink-900 focus-within:pl-2"
            >
              <div className="flex gap-2">
                <span
                  data-focus="row"
                  tabIndex={-1}
                  className="w-7 shrink-0 pt-2 font-sans text-body font-bold tabular-nums text-ink-900"
                >
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <div data-focus="field">
                    {renderEditor({
                      item,
                      index,
                      focused,
                      update: (next) => update(index, next),
                    })}
                  </div>
                  {showControls && hasRowActions ? (
                    <div
                      onMouseDownCapture={() => {
                        pointerInControls.current = true;
                      }}
                      onMouseUpCapture={() => {
                        pointerInControls.current = false;
                      }}
                      onClickCapture={() => {
                        pointerInControls.current = false;
                      }}
                      className="flex flex-wrap items-center gap-x-4 gap-y-1.5"
                    >
                      {extra}
                      {index > 0 ? (
                        <Button
                          variant="text"
                          data-focus="up"
                          aria-label={S.list.moveControl('up', what)}
                          onClick={() => move(index, index - 1)}
                        >
                          {S.actions.moveUp}
                        </Button>
                      ) : null}
                      {index < items.length - 1 ? (
                        <Button
                          variant="text"
                          data-focus="down"
                          aria-label={S.list.moveControl('down', what)}
                          onClick={() => move(index, index + 1)}
                        >
                          {S.actions.moveDown}
                        </Button>
                      ) : null}
                      {canRemove ? (
                        <Button
                          variant="text"
                          aria-label={S.list.removeControl(what)}
                          onClick={() => remove(index)}
                        >
                          {S.actions.remove}
                        </Button>
                      ) : null}
                      {transfer ? (
                        <Button
                          variant="text"
                          aria-label={`${transfer.label}, ${what}`}
                          onClick={() => {
                            if (items.length > 1) {
                              const nextIdx = Math.min(index, items.length - 2);
                              setFocusedIndex(nextIdx);
                              focusNext({ kind: 'entry', index: nextIdx });
                            } else {
                              setFocusedIndex(null);
                              onEmptyFocus?.();
                            }
                            transfer.onTransfer(index);
                          }}
                        >
                          {transfer.label}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </BlockChrome>
      {undoable ? (
        <p className="flex flex-wrap items-baseline gap-x-3 pt-2 font-sans text-meta text-ink-500">
          <span>{S.list.removed(describe(undoable.item, undoable.index))}</span>
          <Button variant="text" data-focus="undo" onClick={undo}>{S.actions.undo}</Button>
        </p>
      ) : null}
    </div>
  );
}
