'use client'

import { createContext, useContext, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Button } from './Button'
import { useFocusNext } from './focus'
import { Outcome } from './Outcome'

/** The name of the row a control sits in ("Panel A", "Ben Okafor"), so its action can be named with it. */
export const RowName = createContext<string | null>(null)

/** For a place's own row buttons: `aria-label={withRow('Change role')}` reads "Change role Ben Okafor". */
export function useRowName() {
  const row = useContext(RowName)
  return (action: string) => (row ? `${action} ${row}` : action)
}

export interface ConfirmInPlaceProps {
  /** The trigger's words: "End all interviews now". Inside a row it is named with the row: "Revoke Panel A". */
  trigger: string
  /** The question, in the person's terms: "End 3 interviews in progress now?" */
  question: string
  /** The verb that does it: "End them now". */
  confirm: string
  /** The verb that keeps things as they are: "Keep them going". */
  cancel: string
  /** `destructive` when it deletes or ends something for someone else. */
  tone?: 'primary' | 'destructive'
  /**
   * Does it. Return the outcome as a sentence ("Ended 3: 1 kept as unfinished,
   * 2 deleted.") and it is said here, with focus on it. Return nothing and
   * focus stays where the place put it, or goes back to the trigger. A place
   * whose action takes the trigger away moves focus itself, in the change
   * that draws it.
   */
  onConfirm: () => void | string | Promise<void | string>
  /** Open from the first render, without moving focus (the specimen page). */
  defaultOpen?: boolean
  /** The consequence, in words: what will happen, to whom, and whether it can be undone. */
  children: ReactNode
  /** `text` for a trigger inside a row (Revoke, Remove); quiet elsewhere. */
  triggerVariant?: 'quiet' | 'text'
  /** For a place that hands focus to the trigger when what held it goes. */
  triggerRef?: RefObject<HTMLButtonElement | null>
}

/**
 * A consequential action, confirmed where it was asked for: never a browser
 * dialog. Opening moves focus to the question so a screen reader hears the
 * consequence; keeping things as they are, or Escape, returns focus to the
 * trigger. After confirming, focus lands on the outcome, or back on the
 * trigger.
 */
export function ConfirmInPlace({
  trigger,
  question,
  confirm,
  cancel,
  tone = 'destructive',
  onConfirm,
  defaultOpen = false,
  triggerVariant = 'quiet',
  triggerRef: placeTrigger,
  children,
}: ConfirmInPlaceProps) {
  const row = useContext(RowName)
  const [open, setOpen] = useState(defaultOpen)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<string | null>(null)
  const questionId = useId()
  const groupRef = useRef<HTMLDivElement>(null)
  const questionRef = useRef<HTMLParagraphElement>(null)
  const ownTrigger = useRef<HTMLButtonElement>(null)
  const triggerRef = placeTrigger ?? ownTrigger
  const outcomeRef = useRef<HTMLParagraphElement>(null)
  const focusNext = useFocusNext((to: 'question' | 'trigger' | 'outcome') =>
    ({ question: questionRef, trigger: triggerRef, outcome: outcomeRef })[to].current)

  const close = () => {
    focusNext('trigger')
    setOpen(false)
  }

  const act = async () => {
    setBusy(true)
    let said: void | string
    try {
      said = await onConfirm()
    } finally {
      setBusy(false)
    }
    if (typeof said === 'string' && said) {
      focusNext('outcome')
      setOutcome(said)
      setOpen(false)
      return
    }
    // Focus the place has already moved stays there; a place that moves it in the same commit comes after this and wins.
    const here = document.activeElement
    if (!here || here === document.body || groupRef.current?.contains(here)) focusNext('trigger')
    setOpen(false)
  }

  if (!open) {
    return (
      <div className="contents">
        <Button
          ref={triggerRef}
          type="button"
          variant={triggerVariant}
          aria-label={row ? `${trigger} ${row}` : undefined}
          onClick={() => {
            focusNext('question')
            setOutcome(null)
            setOpen(true)
          }}
        >
          {trigger}
        </Button>
        {outcome ? (
          <Outcome ref={outcomeRef} className="mt-2 basis-full">
            {outcome}
          </Outcome>
        ) : null}
      </div>
    )
  }

  return (
    <div
      ref={groupRef}
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation()
          close()
        }
      }}
      className="max-w-measure border-l-[6px] border-ink-900 py-1 pl-4 font-sans motion-safe:animate-settle"
    >
      <p id={questionId} ref={questionRef} tabIndex={-1} className="text-body font-bold text-ink-900">
        {question}
      </p>
      <div className="mt-1 text-body text-ink-700">{children}</div>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button type="button" variant={tone} pending={busy} onClick={() => void act()}>
          {confirm}
        </Button>
        <Button type="button" variant="quiet" disabled={busy} onClick={close}>
          {cancel}
        </Button>
      </div>
    </div>
  )
}
