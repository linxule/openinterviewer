'use client'

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface CitationProps {
  /** e.g. "t.4" */
  label: string
  /** The question that drew the words out, in the interviewer's voice, above them. */
  question?: ReactNode
  /** Note content: the located words and their coordinate. */
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
}

/**
 * Footnote grammar, not tooltip grammar: the note unfolds in document flow
 * beneath the trigger and pushes following content down. For a margin-column
 * placement, use the controlled open/onOpenChange mode and render the note
 * inside a WithMargin margin slot instead of relying on this in-flow layout.
 */
export function Citation({ label, question, children, open, onOpenChange, className }: CitationProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = open !== undefined
  const isOpen = isControlled ? open : uncontrolledOpen
  const triggerId = useId()
  const regionId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)

  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Escape' && isOpen) {
      event.stopPropagation()
      setOpen(false)
      buttonRef.current?.focus()
    }
  }

  return (
    <span className={cn(className)} onKeyDown={handleKeyDown}>
      <button
        ref={buttonRef}
        id={triggerId}
        type="button"
        aria-expanded={isOpen}
        aria-controls={regionId}
        onClick={() => setOpen(!isOpen)}
        className="whitespace-nowrap px-0.5 align-super font-mono text-[11px] font-medium text-ink-900 underline decoration-[1.5px] underline-offset-2 hover:bg-paper-2 aria-expanded:bg-ink-900 aria-expanded:px-1 aria-expanded:text-paper-0 aria-expanded:no-underline"
      >
        {label}
      </button>
      {isOpen ? (
        <span
          id={regionId}
          role="region"
          aria-labelledby={triggerId}
          className="citation-note mt-2 block border-l-[6px] border-ink-900 bg-paper-2 p-4 font-serif"
        >
          {question ? (
            <span className="mb-2 block font-sans text-question font-medium text-ink-500">{question}</span>
          ) : null}
          {children}
        </span>
      ) : null}
    </span>
  )
}
