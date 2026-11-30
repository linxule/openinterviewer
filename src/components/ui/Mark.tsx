import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/**
 * Who stands behind a marked passage. A person's mark is theirs. The model's
 * is a suggestion until a person keeps, changes or removes it, and then it
 * carries that person's name.
 */
export type MarkedBy =
  | { kind: 'person'; name: string }
  | { kind: 'model'; decision?: { kind: 'kept' | 'changed' | 'removed'; name: string } }

/** Solid when a person stands behind it; dotted while it is the model's suggestion. */
function firm(by: MarkedBy): boolean {
  return by.kind === 'person' || (by.decision !== undefined && by.decision.kind !== 'removed')
}

function removed(by: MarkedBy): boolean {
  return by.kind === 'model' && by.decision?.kind === 'removed'
}

const DECISION_WORDS = { kept: 'Kept by', changed: 'Changed by', removed: 'Removed by' } as const

function byline(by: MarkedBy): string {
  if (by.kind === 'person') return by.name
  return by.decision ? `${DECISION_WORDS[by.decision.kind]} ${by.decision.name}` : 'Suggested'
}

function spoken(by: MarkedBy): string {
  if (by.kind === 'person') return `Marked by ${by.name}: `
  return by.decision ? `${DECISION_WORDS[by.decision.kind]} ${by.decision.name}: ` : 'Suggested passage: '
}

export interface MarkProps {
  by: MarkedBy
  children: ReactNode
}

/**
 * Marked words inside a participant's turn. The line under them says who
 * stands behind the mark: solid wine for a person, dotted wine for the
 * model's suggestion. Where both marked the same words, render the person's.
 * A removed suggestion draws nothing in the text; its note says who removed it.
 */
export function Mark({ by, children }: MarkProps) {
  if (removed(by)) return <>{children}</>
  return (
    <mark
      className={cn(
        'bg-transparent text-inherit underline decoration-evidence underline-offset-[0.28em] [text-decoration-skip-ink:auto]',
        firm(by) ? 'decoration-2' : 'decoration-dotted decoration-[1.5px]'
      )}
    >
      <span className="sr-only">{spoken(by)}</span>
      {children}
    </mark>
  )
}

export interface MarkNoteProps {
  by: MarkedBy
  /** The passage's code: a `<Code>`. */
  code?: ReactNode
  /** The model's sentence on why it chose the passage. The model's voice: sans, quiet. */
  reason?: string
  /**
   * The model's quotation when it is not found exactly once in the
   * transcript. It is never set as someone's words and never underlined.
   */
  unlocated?: string
  /** The person's controls: keep, change, remove, restore, add a memo. Absent for a reader. */
  actions?: ReactNode
  /** Memos on this passage. */
  children?: ReactNode
}

/**
 * The note beside a mark. Its rule repeats the mark's line (solid for a
 * person, dotted for a suggestion); its byline is a name or "Suggested", in
 * the same place, so who marked what reads at a glance and on reading.
 */
export function MarkNote({ by, code, reason, unlocated, actions, children }: MarkNoteProps) {
  const isRemoved = removed(by)
  return (
    <div
      className={cn(
        'border-l-2 border-evidence pl-3 font-sans',
        !firm(by) && 'border-dotted',
        isRemoved && 'border-ink-300'
      )}
    >
      {code ? <div className={cn('text-meta', isRemoved && 'line-through')}>{code}</div> : null}
      <p className={cn('text-meta', by.kind === 'person' || by.decision ? 'text-ink-900' : 'text-ink-500')}>
        {byline(by)}
      </p>
      {unlocated !== undefined ? (
        <>
          <p className="mt-1 text-meta text-ink-500">Not found in the transcript</p>
          <p className="mt-1 text-body text-ink-700">{`“${unlocated}”`}</p>
        </>
      ) : null}
      {reason ? <p className="mt-1 text-meta text-ink-500">{reason}</p> : null}
      {children ? <div className="mt-3 space-y-3">{children}</div> : null}
      {actions ? <div className="mt-2 flex flex-wrap gap-x-3">{actions}</div> : null}
    </div>
  )
}
