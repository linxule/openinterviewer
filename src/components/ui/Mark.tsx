import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { UnlocatedLines } from './Unlocated'

/**
 * Who stands behind a marked passage. A person's mark is theirs. The model's
 * is a suggestion until a person keeps, changes or removes it, and then it
 * carries that person's name.
 */
export type MarkedBy =
  | { kind: 'person'; name: string }
  | { kind: 'model'; decision?: { kind: 'kept' | 'changed' | 'removed'; name: string } }

/** Marked when a person stands behind it; open while it is the model's suggestion. */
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
 * Marked words inside a participant's turn. A person's mark is a stroke of
 * the study's marking ink, the only colour on the sheet, and dark enough to
 * stay a grey band where there is no colour at all. The model's suggestion
 * is the outline of a mark not yet made, dashed and empty, in the tool's own
 * ink. Keeping it fills it, and no word moves. Where both marked the same
 * words, render the person's. A removed suggestion draws nothing in the
 * text; its note says who removed it.
 */
export function Mark({ by, children }: MarkProps) {
  if (removed(by)) return <>{children}</>
  return (
    <mark className={firm(by) ? 'mark-made' : 'mark-open'}>
      <span className="sr-only">{spoken(by)}</span>
      {children}
    </mark>
  )
}

/**
 * A person's name where they marked or wrote while reading, under the
 * study's marker: on a memo, and beside an interview they have marked. The
 * marking ink is used here, in Mark, in MarkRail / MarkNote and on the words
 * a person is choosing, and nowhere else.
 */
export function MarkedName({ children }: { children: string }) {
  return <span className="mark-name font-bold">{children}</span>
}

export interface MarkRailProps {
  by: MarkedBy
  className?: string
  children: ReactNode
}

/**
 * The 3-state reading edge beside a mark or cross-case finding: a 6 px bar of
 * the study's marking ink when a person stands behind it, a 2 px dashed ink
 * line while it is the model's suggestion, and a quiet 2 px rule when removed.
 * Padding compensates for border width so the text column stays aligned.
 */
export function MarkRail({ by, className, children }: MarkRailProps) {
  return (
    <div
      className={cn(
        'font-sans',
        removed(by)
          ? 'border-l-2 border-ink-400 pl-4'
          : firm(by)
            ? 'border-l-[6px] border-evidence pl-3'
            : 'border-l-2 border-dashed border-ink-900 pl-4',
        className
      )}
    >
      {children}
    </div>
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
 * The note beside a mark. Its edge repeats the mark: a bar of the marker for
 * a person, a dashed black line for a suggestion. Its byline is a name or
 * "Suggested", in the same place, so who marked what reads at a glance and
 * on reading.
 */
export function MarkNote({ by, code, reason, unlocated, actions, children }: MarkNoteProps) {
  const isRemoved = removed(by)
  return (
    <MarkRail by={by}>
      {code ? <div className={cn('text-body', isRemoved && 'line-through')}>{code}</div> : null}
      <p className={cn('text-meta', by.kind === 'person' || by.decision ? 'font-semibold text-ink-900' : 'text-ink-500')}>
        {byline(by)}
      </p>
      {unlocated !== undefined ? (
        <div className="mt-1">
          <UnlocatedLines quote={unlocated} />
        </div>
      ) : null}
      {reason ? <p className="mt-1 text-meta text-ink-500">{reason}</p> : null}
      {children ? <div className="mt-3 space-y-3">{children}</div> : null}
      {actions ? <div className="mt-2 flex flex-wrap gap-x-3">{actions}</div> : null}
    </MarkRail>
  )
}
