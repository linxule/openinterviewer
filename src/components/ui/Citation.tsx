'use client'

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Coordinate } from './Coordinate'
import { SPEAKER } from './Turn'
import { Verbatim } from './Verbatim'

export interface CitationProps {
  /** e.g. "t.4" */
  label: string
  /** The question that drew the words out, in the interviewer's voice, above them. */
  question?: ReactNode
  /** The participant's words as the record holds them: no quotation marks, the study's quote hangs before them. */
  words: string
  /** Where the words are: "Interview 12 · turn 4". */
  where: string
  /** The way to the words in their transcript, beside `where`. */
  action?: ReactNode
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
export function Citation({ label, question, words, where, action, open, onOpenChange, className }: CitationProps) {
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
          className="citation-note mt-2 block border-l-[6px] border-ink-900 py-1 pl-4 font-serif"
        >
          {question ? (
            <span className="mb-2 block font-sans text-question font-medium text-ink-500"><span className="sr-only">{SPEAKER.interviewer}</span>{question}</span>
          ) : null}
          <Verbatim as="span" size="prose" hang className="block text-ink-900"><span className="sr-only">{SPEAKER.participant}</span>{words}</Verbatim>
          <span className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-sans">
            <Coordinate>{where}</Coordinate>
            {action}
          </span>
        </span>
      ) : null}
    </span>
  )
}
