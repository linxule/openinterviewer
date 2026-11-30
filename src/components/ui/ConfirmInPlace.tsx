'use client'

import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from './Button'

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
   * focus stays where the place put it, or, if it was lost, goes back to the
   * trigger, or to its row if the action took the trigger away.
   */
  onConfirm: () => void | string | Promise<void | string>
  /** Open from the first render, without moving focus (the specimen page). */
  defaultOpen?: boolean
  /** The consequence, in words: what will happen, to whom, and whether it can be undone. */
  children: ReactNode
  /** `text` for a trigger inside a row (Revoke, Remove); quiet elsewhere. */
  triggerVariant?: 'quiet' | 'text'
}

/**
 * A consequential action, confirmed where it was asked for: never a browser
 * dialog. Opening moves focus to the question so a screen reader hears the
 * consequence; keeping things as they are, or Escape, returns focus to the
 * trigger. After confirming, focus lands on the outcome or, failing that,
 * somewhere still on the page.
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
  children,
}: ConfirmInPlaceProps) {
  const row = useContext(RowName)
  const [open, setOpen] = useState(defaultOpen)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<string | null>(null)
  const questionId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const questionRef = useRef<HTMLParagraphElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const outcomeRef = useRef<HTMLParagraphElement>(null)
  const focusNext = useRef<'question' | 'trigger' | 'outcome' | null>(null)

  useEffect(() => {
    if (focusNext.current === 'question') questionRef.current?.focus()
    if (focusNext.current === 'trigger') triggerRef.current?.focus()
    if (focusNext.current === 'outcome') outcomeRef.current?.focus()
    focusNext.current = null
  }, [open, outcome])

  const close = () => {
    focusNext.current = 'trigger'
    setOpen(false)
  }

  const act = async () => {
    // Where focus can go if the action removes this control: the row it sits in.
    const home = rootRef.current?.closest<HTMLElement>('li, [data-confirm-home]') ?? null
    setBusy(true)
    let said: void | string
    try {
      said = await onConfirm()
    } finally {
      setBusy(false)
    }
    if (typeof said === 'string' && said) {
      focusNext.current = 'outcome'
      setOutcome(said)
      setOpen(false)
      return
    }
    setOpen(false)
    // After the place has had its turn: a place that said the outcome itself keeps focus there.
    setTimeout(() => {
      const lost = !document.activeElement || document.activeElement === document.body
      if (!lost) return
      if (triggerRef.current?.isConnected) {
        triggerRef.current.focus()
      } else if (home?.isConnected) {
        if (!home.hasAttribute('tabindex')) home.setAttribute('tabindex', '-1')
        home.focus()
      }
    }, 0)
  }

  if (!open) {
    return (
      <div ref={rootRef} className="contents">
        <Button
          ref={triggerRef}
          type="button"
          variant={triggerVariant}
          aria-label={row ? `${trigger} ${row}` : undefined}
          onClick={() => {
            focusNext.current = 'question'
            setOutcome(null)
            setOpen(true)
          }}
        >
          {trigger}
        </Button>
        {outcome ? (
          <p ref={outcomeRef} tabIndex={-1} className="mt-2 basis-full font-sans text-body text-ink-900 outline-none focus-visible:outline-[3px] motion-safe:animate-settle">
            {outcome}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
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
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant={tone} disabled={busy} onClick={() => void act()}>
          {confirm}
        </Button>
        <Button type="button" variant="quiet" disabled={busy} onClick={close}>
          {cancel}
        </Button>
      </div>
    </div>
  )
}
