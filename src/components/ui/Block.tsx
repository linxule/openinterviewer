'use client'

import type { ReactNode } from 'react'

export interface BlockListProps {
  /** The section it lists: "Consent page". Names the list for a screen reader. */
  label: string
  /**
   * The last thing that happened to the list, said once: "Moved to position 3
   * of 5." Pass it when the list owns its announcements; omit it when the page
   * announces through its own live region.
   */
  status?: string
  children: ReactNode
  className?: string
}

/**
 * The ordered list a researcher composes: numbered paragraphs, set apart by
 * space and their numbers, no lines and no cards. Chrome only: moving,
 * removing and undo are the place's.
 */
export function BlockList({ label, status, children, className }: BlockListProps) {
  return (
    <div className={className}>
      <ol aria-label={label}>
        {children}
      </ol>
      {status !== undefined ? (
        <p role="status" className="min-h-5 pt-2 font-sans text-meta text-ink-500">
          {status}
        </p>
      ) : null}
    </div>
  )
}

export interface BlockProps {
  /** 1-based. */
  position: number
  count: number
  /** The open row shows its editor and its controls. At most one row on a page is open. */
  open?: boolean
  /** Opens the row. Omit for a reader: the row is then text only. */
  onOpen?: () => void
  /** The open row's controls: move up, move down, remove, done. `<Button variant="text">` each. */
  controls?: ReactNode
  /** The block's words when closed; its editor when open. */
  children: ReactNode
}

/**
 * One block: a paragraph with a handle. The number is the handle. A closed row
 * is one button (the whole paragraph opens it); the open row is a group with
 * its field and controls. The `data-focus` and `data-index` hooks are where a
 * place's list puts focus after a move or a removal.
 */
export function Block({ position, count, open = false, onOpen, controls, children }: BlockProps) {
  const where = `Block ${position} of ${count}`
  const number = (
    <span
      aria-hidden={open ? undefined : true}
      data-focus={open ? 'row' : undefined}
      tabIndex={open ? -1 : undefined}
      className="w-7 shrink-0 pt-px font-sans text-body font-bold tabular-nums text-ink-900 outline-none"
    >
      {position}
    </span>
  )

  if (!onOpen) {
    return (
      <li data-index={position - 1} className="flex gap-2 py-3">
        {number}
        <div className="min-w-0 flex-1">{children}</div>
      </li>
    )
  }

  if (!open) {
    return (
      <li data-index={position - 1}>
        <button
          type="button"
          data-focus="open"
          aria-expanded={false}
          onClick={onOpen}
          className="-mx-3 flex w-[calc(100%+1.5rem)] gap-2 px-3 py-3 text-left transition-colors hover:bg-paper-2 focus-visible:outline-offset-[-3px]"
        >
          <span className="sr-only">{`${where}, `}</span>
          {number}
          <span className="min-w-0 flex-1">{children}</span>
        </button>
      </li>
    )
  }

  return (
    <li data-index={position - 1} className="my-2 border-l-[6px] border-ink-900 pl-3">
      <div role="group" aria-label={where} className="flex gap-2 py-4">
        {number}
        <div className="min-w-0 flex-1 space-y-2">
          <div data-focus="field">{children}</div>
          {controls ? <div className="flex flex-wrap items-center gap-x-4">{controls}</div> : null}
        </div>
      </div>
    </li>
  )
}
