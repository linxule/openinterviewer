'use client'

import { forwardRef, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

const ROW_CLOSED =
  '-mx-3 w-[calc(100%+1.5rem)] px-3 text-left transition-colors hover:bg-paper-2 focus-visible:outline-offset-[-3px]'
const ROW_OPEN = 'my-2 border-l-[6px] border-ink-900 pl-3'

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
      className="w-7 shrink-0 pt-px font-sans text-body font-bold tabular-nums text-ink-900"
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
          className={cn(ROW_CLOSED, 'flex gap-2 py-3')}
        >
          <span className="sr-only">{`${where}, `}</span>
          {number}
          <span className="min-w-0 flex-1">{children}</span>
        </button>
      </li>
    )
  }

  return (
    <li data-index={position - 1} className={ROW_OPEN}>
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

export interface EditRowProps {
  /** Names the open group for screen readers ("Page label"). */
  label: string
  open: boolean
  onOpen: () => void
  /** Controls under the editor when open, such as Done. */
  controls?: ReactNode
  /** The row's summary when closed; its editor when open. */
  children: ReactNode
}

/**
 * One editable row outside a numbered list: shares `Block`'s closed hover
 * button look and open 6 px left-rule group look.
 */
export const EditRow = forwardRef<HTMLButtonElement, EditRowProps>(function EditRow(
  { label, open, onOpen, controls, children },
  ref
) {
  if (!open) {
    return (
      <button
        ref={ref}
        type="button"
        aria-expanded={false}
        onClick={onOpen}
        className={cn(ROW_CLOSED, 'block space-y-1 py-2')}
      >
        {children}
      </button>
    )
  }

  return (
    <div role="group" aria-label={label} className={cn(ROW_OPEN, 'space-y-2 py-3')}>
      <div>{children}</div>
      {controls ? <div className="flex flex-wrap items-center justify-end gap-x-4">{controls}</div> : null}
    </div>
  )
})
