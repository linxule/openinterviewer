'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Code as CodePart, MarkNote, Outcome, useFocusNext } from '@/components/ui';
import { personName, withPeople, type MemosPort, type PassagesPort } from '@/components/interviews/port';
import { Memos, WHEN_ACTIVE, type MemosHandle } from '@/components/memos/Memos';
import { cn } from '@/lib/cn';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import type { Memo, PassageChange } from '@/lib/reading/types';
import { CodeChoice, matchCode } from './CodeChoice';
import { codeLabel, type PassageDecision, type ShownPassage } from './shown';
import { S } from './strings';

export interface PassageNoteProps {
  port: Pick<PassagesPort, 'setDecision' | 'addCode'> & MemosPort;
  studyId: string;
  /** The signed-in person. */
  person: Person;
  /** Everyone the page's replies have named, for the name of whoever changed this passage first. */
  people: readonly Person[];
  /** The interview's memos and its passages' as the page read them, or null when that read failed: the note then shows no memos and offers none. */
  memos: { memos: readonly Memo[]; people: readonly Person[] } | null;
  canWrite: boolean;
  shown: ShownPassage;
  codebook: readonly Code[];
  onCodeAdded: (code: Code) => void;
  /** The decision as it now stands: the person's own, or someone else's that came first, with the people that reply named. */
  onDecision: (decision: PassageDecision, people?: readonly Person[]) => void;
  /** Reads the interview's passages and decisions again, after a reply that may or may not have been stored. */
  onCheck: () => Promise<void>;
}

/**
 * The note for one passage, beside the turn it is in: its code, who stands
 * behind it, the model's reason, the memos on it, and for someone who can
 * edit, what they can do with it. A decision is compare-and-set: when someone
 * else changed the passage first, the note says who and shows their change.
 */
export function PassageNote({ port, studyId, person, people, memos, canWrite, shown, codebook, onCodeAdded, onDecision, onCheck }: PassageNoteProps) {
  const { passage } = shown;
  const [changing, setChanging] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ words: string; failed?: true; check?: true } | null>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  const focusSaid = useFocusNext((_: 'said') => saidRef.current);
  const rootRef = useRef<HTMLDivElement>(null);
  const memosRef = useRef<MemosHandle>(null);
  const memoRef = useRef<HTMLButtonElement>(null);
  const isChanging = changing !== null;
  const target = { kind: 'passage', passageId: passage.id } as const;

  // Changing a code opens on the code the passage has now.
  useLayoutEffect(() => {
    if (isChanging) (rootRef.current?.querySelector<HTMLElement>('input[type="radio"]:checked') ?? rootRef.current?.querySelector<HTMLElement>('input[type="text"]'))?.focus();
  }, [isChanging]);

  /** Back to the control that opened the memo box; the note takes focus first, which brings its controls out. */
  const focusMemo = () => {
    rootRef.current?.focus();
    memoRef.current?.focus();
  };

  // Inside the note, so its controls stay out while the person reads it.
  const say = (next: { words: string; failed?: true; check?: true }) => {
    setMessage(next);
    focusSaid('said');
  };

  const decide = async (change: PassageChange | null, done: string) => {
    setBusy(true);
    const reply = await port.setDecision({ target, change, expectedVersion: shown.version });
    setBusy(false);
    if (reply.status === 'saved') {
      onDecision({ version: reply.version, by: person.id, at: Date.now(), target, change });
      setChanging(null);
      say({ words: done });
    } else if (reply.status === 'conflict') {
      const current = reply.current as PassageDecision;
      onDecision(current, reply.people);
      setChanging(null);
      say({ words: S.note.changedFirst(personName(withPeople(people, reply.people), current.by) ?? S.note.unknownPerson) });
    } else say({ words: S.reply[reply.status], ...(reply.status === 'ambiguous' ? { check: true as const } : { failed: true as const }) });
  };

  /** Sets the passage's code to a label, adding the label to the codebook when it is new. */
  const setCode = async (label: string, done: (code: Code | null) => string) => {
    const wanted = label.trim();
    let code = wanted ? matchCode(codebook, wanted) : null;
    if (wanted && !code) {
      setBusy(true);
      const reply = await port.addCode({ studyId, label: wanted });
      setBusy(false);
      if (reply.status !== 'added' && reply.status !== 'exists') return say({ words: S.reply[reply.status], failed: true });
      code = reply.code;
      onCodeAdded(reply.code);
    }
    await decide({ kind: 'set-code', code: code ? { codeId: code.id } : null }, done(code));
  };

  const saveChange = (typed: string) => void setCode(typed, (code) => S.note.changed(code?.label ?? null));

  const label = shown.code ? codeLabel(shown.code, codebook) : null;
  const suggestion = shown.by.kind === 'model' && !shown.by.decision;

  const memo = memos ? <Button ref={memoRef} variant="text" onClick={() => memosRef.current?.add()}>{S.note.memo}</Button> : null;
  // A suggestion waits for a decision, so its choices show; any other note's controls open when it is the active one.
  const actions = !canWrite || changing !== null ? undefined : (
    <div className={cn('flex-wrap gap-x-3', suggestion ? 'flex' : WHEN_ACTIVE)}>
      {shown.removed ? (
        <Button variant="text" pending={busy} onClick={() => void decide(null, S.note.restored)}>{S.note.restore}</Button>
      ) : (
        <>
          {suggestion ? (
            <Button variant="text" pending={busy} onClick={() => void setCode(label?.label ?? '', () => S.note.kept)}>{S.note.keep}</Button>
          ) : null}
          <Button variant="text" pending={busy} onClick={() => { setMessage(null); setChanging(label?.label ?? ''); }}>{S.note.change}</Button>
          <Button variant="text" pending={busy} onClick={() => void decide({ kind: 'exclude' }, S.note.removed)}>{S.note.remove}</Button>
        </>
      )}
      {memo}
    </div>
  );

  return (
    <div
      ref={rootRef}
      role="group"
      tabIndex={canWrite ? 0 : -1}
      data-passage={passage.id}
      aria-label={passage.span ? S.note.label(passage.span.turn, passage.text) : S.note.unlocatedLabel(passage.text)}
      className="group/own outline-offset-4"
    >
      <MarkNote
        by={shown.by}
        code={label ? <CodePart label={label.label} proposed={label.proposed} /> : undefined}
        reason={passage.source === 'reading' ? passage.modelReason : undefined}
        unlocated={passage.span ? undefined : passage.text}
        actions={actions}
      >
        {shown.markedBy ? <p className="text-meta text-ink-500">{S.note.markedBy(shown.markedBy)}</p> : null}
        {changing !== null ? (
          <div
            className="space-y-2"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !busy) {
                event.stopPropagation();
                setChanging(null);
                rootRef.current?.focus();
              }
            }}
          >
            <CodeChoice codebook={codebook} value={changing} onChange={setChanging} onEnter={() => { if (!busy) saveChange(changing); }} />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" pending={busy && S.note.saving} onClick={() => saveChange(changing)}>
                {S.note.save}
              </Button>
              <Button disabled={busy} onClick={() => { setChanging(null); rootRef.current?.focus(); }}>{S.note.cancel}</Button>
            </div>
          </div>
        ) : null}
        {message ? (
          <Outcome ref={saidRef} size="meta" failed={message.failed}>
            {message.words}{' '}
            {message.check ? <Button variant="text" onClick={() => void onCheck().then(() => setMessage(null))}>{S.check}</Button> : null}
          </Outcome>
        ) : null}
        {memos ? (
          <Memos
            ref={memosRef}
            port={port}
            studyId={studyId}
            target={target}
            person={person}
            canWrite={canWrite}
            initial={memos}
            layout={{ kind: 'note', onClosed: focusMemo }}
          />
        ) : null}
      </MarkNote>
    </div>
  );
}
