'use client'

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from './Button'

export interface ConfirmInPlaceProps {
  /** The trigger's words: "End all interviews now". */
  trigger: string
  /** The question, in the person's terms: "End 3 interviews in progress now?" */
  question: string
  /** The verb that does it: "End them now". */
  confirm: string
  /** The verb that keeps things as they are: "Keep them going". */
  cancel: string
  /** `destructive` when it deletes or ends something for someone else. */
  tone?: 'primary' | 'destructive'
  onConfirm: () => void | Promise<void>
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
  children,
}: ConfirmInPlaceProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [busy, setBusy] = useState(false)
  const questionId = useId()
  const questionRef = useRef<HTMLParagraphElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const focusNext = useRef<'question' | 'trigger' | null>(null)

  useEffect(() => {
    if (focusNext.current === 'question') questionRef.current?.focus()
    if (focusNext.current === 'trigger') triggerRef.current?.focus()
    focusNext.current = null
  }, [open])

  const close = () => {
    focusNext.current = 'trigger'
    setOpen(false)
  }

  const act = async () => {
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  if (!open) {
    return (
      <Button
        ref={triggerRef}
        type="button"
        variant={triggerVariant}
        onClick={() => {
          focusNext.current = 'question'
          setOpen(true)
        }}
      >
        {trigger}
      </Button>
    )
  }

  return (
    <div
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation()
          close()
        }
      }}
      className="max-w-measure border-l-2 border-ink-900 py-1 pl-4 font-sans motion-safe:animate-settle"
    >
      <p id={questionId} ref={questionRef} tabIndex={-1} className="text-body font-semibold text-ink-900">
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
