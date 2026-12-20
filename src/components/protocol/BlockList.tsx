'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Block, BlockList as BlockChrome, Button } from '@/components/ui';
import { S } from './strings';
import { useAnnounce } from '@/components/ui';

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
 * The one ordered-list editor, drawn with the system's `BlockList` and `Block`:
 * every row shows its words; the open row has a field and its controls. Moving
 * keeps focus on the moved row and announces where it went; a removed row can
 * be brought back with Undo until the next change to the list. There is no
 * dragging: buttons work the same for keyboard, touch and screen readers.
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
  const root = useRef<HTMLDivElement>(null);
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
  // Null at first, so a list that mounts with a row to open (a section opened by "Show me") focuses it.
  const previousActive = useRef<number | null>(null);

  useLayoutEffect(() => {
    const list = root.current;
    const find = (index: number, target: FocusTarget) =>
      target === 'undo'
        ? list?.querySelector<HTMLElement>('[data-focus="undo"]')
        : list?.querySelector<HTMLElement>(`li[data-index="${index}"] [data-focus="${target}"]`);
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (pending) {
      (find(pending.index, pending.target) ?? find(pending.index, 'row') ?? find(pending.index, 'open') ?? find(0, 'undo'))?.focus();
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

  return (
    <div ref={root} data-list={name}>
      <BlockChrome label={label}>
        {items.map((item, index) => {
          const open = canEdit && active === index;
          const what = describe(item, index);
          return (
            <Block
              key={keys[index]}
              position={index + 1}
              count={items.length}
              open={open}
              onOpen={canEdit ? () => onActive(index) : undefined}
              controls={open ? (
                <>
                  {index > 0 ? (
                    <Button variant="text" data-focus="up" aria-label={S.list.moveControl('up', what)} onClick={() => move(index, index - 1)}>
                      {S.actions.moveUp}
                    </Button>
                  ) : null}
                  {index < items.length - 1 ? (
                    <Button variant="text" data-focus="down" aria-label={S.list.moveControl('down', what)} onClick={() => move(index, index + 1)}>
                      {S.actions.moveDown}
                    </Button>
                  ) : null}
                  {canRemove ? (
                    <Button variant="text" aria-label={S.list.removeControl(what)} onClick={() => remove(index)}>
                      {S.actions.remove}
                    </Button>
                  ) : null}
                  {transfer ? (
                    <Button
                      variant="text"
                      aria-label={`${transfer.label}, ${what}`}
                      onClick={() => {
                        pendingFocus.current = { index: Math.min(index, items.length - 2), target: 'open' };
                        onActive(null);
                        transfer.onTransfer(index);
                      }}
                    >
                      {transfer.label}
                    </Button>
                  ) : null}
                  <Button variant="text" className="ml-auto" onClick={() => close(index)}>{S.actions.done}</Button>
                </>
              ) : undefined}
            >
              {open ? renderEditor({ item, index, update: (next) => update(index, next) }) : renderView(item, index)}
            </Block>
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
