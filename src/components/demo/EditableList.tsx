import { useRef, useState, type ReactNode } from 'react';
import { Button, useFocusNext } from '@/components/ui';
import { cn } from '@/lib/cn';

type ListFocus =
  | { kind: 'field'; index: number }
  | { kind: 'move'; index: number; dir: 'up' | 'down' }
  | { kind: 'add' };

/**
 * An ordered list the researcher composes in place. A row's Move up, Move down
 * and Remove show while focus or the pointer is in it, and focus stays with
 * what was acted on: the moved row's same control (its field once that control
 * is gone at an end of the list), the next field after a removal, Add once the
 * list is empty, a new row's field after Add.
 */
export function EditableList({ label, items, name, addLabel, onChange, renderItem }: {
  label: string;
  items: readonly string[];
  /** How a row's controls name it: "Move <name> up". */
  name: (item: string, index: number) => string;
  addLabel: string;
  onChange: (next: readonly string[]) => void;
  /** The row's one field; `insertAfter` adds an empty row under it. */
  renderItem: (index: number, insertAfter: () => void) => ReactNode;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);

  const focusNext = useFocusNext<ListFocus>((to) => {
    if (to.kind === 'add') return add.current;
    const row = list.current?.querySelector<HTMLElement>(`li[data-index="${to.index}"]`);
    const field = row?.querySelector<HTMLElement>('input, textarea');
    if (to.kind === 'field') return field;
    return row?.querySelector<HTMLElement>(`[data-focus="${to.dir}"]`) ?? field;
  });

  function insert(at: number) {
    onChange([...items.slice(0, at), '', ...items.slice(at)]);
    setActiveIndex(at);
    focusNext({ kind: 'field', index: at });
  }

  function remove(index: number) {
    const next = items.filter((_, position) => position !== index);
    onChange(next);
    if (next.length === 0) {
      setActiveIndex(null);
      focusNext({ kind: 'add' });
      return;
    }
    const target = Math.min(index, next.length - 1);
    setActiveIndex(target);
    focusNext({ kind: 'field', index: target });
  }

  function move(index: number, dir: 'up' | 'down') {
    const target = dir === 'up' ? index - 1 : index + 1;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
    setActiveIndex(target);
    focusNext({ kind: 'move', index: target, dir });
  }

  return (
    <div className="max-w-measure space-y-4">
      {items.length > 0 ? (
        <ol ref={list} aria-label={label} className="space-y-3">
          {items.map((item, index) => {
            const rowName = name(item, index);
            return (
              <li key={index} data-index={index} onFocusCapture={() => setActiveIndex(index)} className="group">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  {renderItem(index, () => insert(index + 1))}
                  <div
                    className={cn(
                      'flex flex-wrap items-baseline gap-x-3',
                      activeIndex !== index && '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity',
                    )}
                  >
                    {index > 0 ? (
                      <Button type="button" variant="text" data-focus="up" aria-label={`Move ${rowName} up`} onClick={() => move(index, 'up')}>
                        Move up
                      </Button>
                    ) : null}
                    {index < items.length - 1 ? (
                      <Button type="button" variant="text" data-focus="down" aria-label={`Move ${rowName} down`} onClick={() => move(index, 'down')}>
                        Move down
                      </Button>
                    ) : null}
                    <Button type="button" variant="text" aria-label={`Remove ${rowName}`} onClick={() => remove(index)}>
                      Remove
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      <div>
        <Button ref={add} type="button" variant="quiet" onClick={() => insert(items.length)}>
          {addLabel}
        </Button>
      </div>
    </div>
  );
}
