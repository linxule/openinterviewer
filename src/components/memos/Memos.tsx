'use client';

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Button, ConfirmInPlace, Empty, Field, Memo as MemoPart, Section } from '@/components/ui';
import { personName, withPeople, type MemosPort } from '@/components/interviews/port';
import { useAnnounce } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import { MAX_MEMO_CHARS, targetKey, type Memo, type MemoTarget } from '@/lib/reading/types';
import { S } from './strings';

export interface MemosProps {
  port: MemosPort;
  studyId: string;
  target: MemoTarget;
  /** The signed-in person: only a memo's author sees Edit and Delete. */
  person: Person;
  /** Whether the person's role lets them write. A reader sees the memos and no box. */
  canWrite: boolean;
  /**
   * A section of a page under its own heading, with its own "Add a memo"; or
   * the lines inside a note, where the note's own row of actions opens the box
   * through `ref` and takes focus back when the box closes.
   */
  layout: { kind: 'section'; id: string; title: string; className?: string } | { kind: 'note'; onClosed: () => void };
  /**
   * Memos a page has already read, with the people they name: an interview's
   * page reads its own and its passages' in one call and hands each target
   * the whole reply. Without it the component reads its target's memos itself.
   */
  initial?: { memos: readonly Memo[]; people: readonly Person[] };
  ref?: Ref<MemosHandle>;
}

export interface MemosHandle {
  /** Opens the box for a new memo. */
  add: () => void;
}

/**
 * A note's controls open on the active note only: the one the person clicked,
 * tapped or reached by keyboard. The note marks itself with `group/own`.
 */
export const WHEN_ACTIVE = 'hidden group-focus-within/own:flex';

type Loaded = { status: 'loading' } | { status: 'memos'; memos: Memo[] } | { status: keyof typeof S.load };
/** The box: closed, a new memo, or one of the person's own being edited. */
type Box = { memoId: string | null; text: string } | null;
type Message = { words: string; check?: 'saved' | 'deleted' };

const oldestFirst = (memos: readonly Memo[], key: string) => memos.filter((memo) => targetKey(memo.target) === key).sort((a, b) => a.at - b.at);

/**
 * The memos on one thing (a study, an interview, a passage, a code, a
 * pattern), oldest first, each with its author's name. Anyone who can edit
 * the project writes one; only its author changes or deletes it; two people's
 * memos on one thing are both kept.
 */
export function Memos({ port, studyId, target, person, canWrite, layout, initial, ref }: MemosProps) {
  const announce = useAnnounce();
  const key = targetKey(target);
  const [loaded, setLoaded] = useState<Loaded>(() => (initial ? { status: 'memos', memos: oldestFirst(initial.memos, key) } : { status: 'loading' }));
  // The target whose memos `initial` already gave: it is not read again.
  const [given] = useState(initial ? key : null);
  const [people, setPeople] = useState<Person[]>(() => withPeople(initial?.people ?? [], [person]));
  const [box, setBox] = useState<Box>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Where focus goes once the change that asked for it is drawn: the box, or the control that opened it.
  // It is state, set with that change, so an effect left over from an earlier render cannot spend it too soon.
  const [focus, setFocus] = useState<{ to: 'box' | 'add' | { edit: string } | { delete: string } } | null>(null);
  const focused = useRef<typeof focus>(null);
  // The same target on every render that names the same thing, so it is read once.
  const [shownTarget, setShownTarget] = useState(target);
  if (targetKey(shownTarget) !== key) setShownTarget(target);

  const load = useCallback(async () => {
    const reply = await port.listMemos({ studyId, target: shownTarget });
    if (reply.status === 'memos') setPeople((known) => withPeople(known, reply.people));
    setLoaded(reply.status === 'memos' ? { status: 'memos', memos: oldestFirst(reply.memos, targetKey(shownTarget)) } : { status: reply.status });
    return reply;
  }, [port, studyId, shownTarget]);

  useEffect(() => {
    if (given !== targetKey(shownTarget)) void load();
  }, [given, shownTarget, load]);

  // In the commit that drew the change: an effect would run a task later, with focus left on the page meanwhile.
  useLayoutEffect(() => {
    // Nothing is drawn until the memos have loaded: the box takes focus when it is there.
    if (focus === null || focused.current === focus || loaded.status === 'loading') return;
    focused.current = focus;
    const next = focus.to;
    if (next === 'box') return boxRef.current?.focus();
    const control = next === 'add' ? '[data-memo-add]' : 'edit' in next ? `[data-memo-edit="${next.edit}"]` : `[data-memo-delete="${next.delete}"] button`;
    const found = rootRef.current?.querySelector<HTMLElement>(control) ?? rootRef.current?.querySelector<HTMLElement>('[data-memo-add]');
    if (found) found.focus();
    else if (layout.kind === 'note') layout.onClosed();
  });

  const say = (next: Message) => {
    setMessage(next);
    announce(next.words);
  };

  const open = (next: NonNullable<Box>) => {
    setFocus({ to: 'box' });
    setMessage(null);
    setBox(next);
  };

  useImperativeHandle(ref, () => ({
    add: () => {
      setFocus({ to: 'box' });
      setMessage(null);
      setBox({ memoId: null, text: '' });
    },
  }), []);

  const close = () => {
    setFocus({ to: box?.memoId ? { edit: box.memoId } : 'add' });
    setBox(null);
  };

  const replace = (memo: Memo) => setLoaded((current) => (
    current.status === 'memos' ? { status: 'memos', memos: current.memos.map((entry) => (entry.id === memo.id ? memo : entry)) } : current
  ));

  const done = (words: string) => {
    close();
    setMessage(null);
    announce(words);
  };

  const save = async () => {
    if (!box) return;
    const text = box.text.trim();
    setBusy(true);
    if (box.memoId === null) {
      const reply = await port.addMemo({ studyId, target, text });
      if (reply.status === 'added') {
        setLoaded((current) => (current.status === 'memos' ? { status: 'memos', memos: [...current.memos, reply.memo] } : current));
        done(S.saved);
      } else say({ words: S.reply[reply.status], ...(reply.status === 'ambiguous' ? { check: 'saved' as const } : {}) });
    } else {
      const editing = loaded.status === 'memos' ? loaded.memos.find((memo) => memo.id === box.memoId) : undefined;
      if (!editing) return setBusy(false);
      const reply = await port.editMemo({ memoId: editing.id, text, expectedAt: editing.editedAt ?? editing.at });
      if (reply.status === 'saved') {
        replace(reply.memo);
        done(S.saved);
      } else {
        if (reply.status === 'conflict') replace(reply.current);
        say({ words: S.reply[reply.status], ...(reply.status === 'ambiguous' ? { check: 'saved' as const } : {}) });
      }
    }
    setBusy(false);
  };

  const remove = async (memo: Memo) => {
    const reply = await port.deleteMemo({ memoId: memo.id });
    if (reply.status === 'deleted') {
      setFocus({ to: 'add' });
      setLoaded((current) => (current.status === 'memos' ? { status: 'memos', memos: current.memos.filter((entry) => entry.id !== memo.id) } : current));
      setMessage(null);
      announce(S.deleted);
    } else {
      setFocus({ to: { delete: memo.id } });
      say({ words: S.reply[reply.status], ...(reply.status === 'ambiguous' ? { check: 'deleted' as const } : {}) });
    }
  };

  /** After a reply that may or may not have been stored: read the memos and say which it was. */
  const check = async (what: 'saved' | 'deleted') => {
    const before = loaded.status === 'memos' ? loaded.memos : [];
    const reply = await load();
    if (reply.status !== 'memos') return;
    const now = oldestFirst(reply.memos, key);
    if (what === 'deleted') {
      if (now.length >= before.length) return say({ words: S.notDeleted });
      setMessage(null);
      return announce(S.deleted);
    }
    const text = box?.text.trim();
    if (now.some((memo) => memo.by === person.id && memo.text === text)) done(S.saved);
    else say({ words: S.notSaved });
  };

  if (loaded.status === 'loading') return null;
  if (loaded.status !== 'memos') {
    return (
      <p className="font-sans text-meta text-ink-700">
        {S.load[loaded.status]} <Button variant="text" onClick={() => void load()}>{S.tryAgain}</Button>
      </p>
    );
  }

  const { memos } = loaded;
  const addButton = canWrite && box === null && layout.kind === 'section' ? (
    <Button data-memo-add="" variant="text" onClick={() => open({ memoId: null, text: '' })}>{S.add}</Button>
  ) : null;

  const editor = box ? (
    <div className="space-y-2">
      <Field label={S.field} voice="words" hint={box.text.length >= MAX_MEMO_CHARS * 0.9 ? S.count(box.text.length) : undefined}>
        <textarea
          ref={boxRef}
          rows={3}
          maxLength={MAX_MEMO_CHARS}
          value={box.text}
          onChange={(event) => setBox({ ...box, text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy) {
              event.stopPropagation();
              close();
            }
          }}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || box.text.trim() === ''} onClick={() => void save()}>{busy ? S.saving : S.save}</Button>
        <Button disabled={busy} onClick={close}>{S.cancel}</Button>
      </div>
    </div>
  ) : null;

  const said = message ? (
    <p className="font-sans text-meta text-ink-900">
      {message.words}{' '}
      {message.check ? <Button variant="text" onClick={() => void check(message.check!)}>{S.check}</Button> : null}
    </p>
  ) : null;

  const list = memos.map((memo) => (
    box?.memoId === memo.id ? <div key={memo.id}>{editor}</div> : (
      <MemoPart
        key={memo.id}
        author={personName(people, memo.by) ?? S.unknownPerson}
        at={memo.at}
        editedAt={memo.editedAt}
        actions={!canWrite || memo.by !== person.id || box !== null ? undefined : (
          // While the question is open it takes the row, Edit steps aside, and the row stays out wherever focus is.
          <div className={`flex-wrap gap-x-3 has-[[role=group]]:flex [&:has([role=group])>[data-memo-edit]]:hidden ${layout.kind === 'note' ? WHEN_ACTIVE : 'flex'}`}>
            <Button data-memo-edit={memo.id} variant="text" onClick={() => open({ memoId: memo.id, text: memo.text })}>{S.edit}</Button>
            <span data-memo-delete={memo.id}>
              <ConfirmInPlace
                trigger={S.delete}
                triggerVariant="text"
                question={S.confirmDelete.question}
                confirm={S.confirmDelete.confirm}
                cancel={S.confirmDelete.cancel}
                onConfirm={() => remove(memo)}
              >
                {S.confirmDelete.consequence}
              </ConfirmInPlace>
            </span>
          </div>
        )}
      >
        {memo.text}
      </MemoPart>
    )
  ));

  if (layout.kind === 'note') {
    if (memos.length === 0 && box === null && !message) return null;
    return (
      <div ref={rootRef} className="space-y-3">
        {list}
        {box?.memoId === null ? editor : null}
        {said}
      </div>
    );
  }

  if (memos.length === 0 && !canWrite) return null;

  return (
    <div ref={rootRef}>
      <Section id={layout.id} title={layout.title} actions={memos.length > 0 ? addButton : undefined} className={layout.className}>
        <div className="max-w-measure space-y-6">
          {memos.length === 0 && box === null ? <Empty action={addButton}>{S.none}</Empty> : list}
          {box?.memoId === null ? editor : null}
          {said}
        </div>
      </Section>
    </div>
  );
}
