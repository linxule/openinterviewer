'use client'

import { forwardRef, useCallback, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { useFocusNext } from './focus'
import { Icon } from './Icon'

/** Never a live region and never out of the tab-by-focus order it is drawn for: those are the part's. */
export interface OutcomeProps extends Omit<HTMLAttributes<HTMLParagraphElement>, 'tabIndex' | 'role' | 'aria-live' | 'children'> {
  /** Something the person asked for did not happen. */
  failed?: boolean
  /** body in a section; meta inside a row or a note. */
  size?: 'body' | 'meta'
  className?: string
  /** The sentence, then at most one way on ("Check", "All interviews"). */
  children: ReactNode
}

/**
 * What happened after the person acted, said once, where they acted. It takes
 * focus (law 14), so it is never also put in a live region: a reader hears it
 * once. A failure carries the alert sign before its words in the error ink, so
 * it reads as a failure without colour, in forced colours too.
 */
export const Outcome = forwardRef<HTMLParagraphElement, OutcomeProps>(function Outcome(
  { failed = false, size = 'body', className, children, ...props },
  ref
) {
  return (
    <p
      {...props}
      ref={ref}
      tabIndex={-1}
      data-outcome={failed ? 'failed' : 'done'}
      className={cn(
        'font-sans font-semibold motion-safe:animate-settle',
        size === 'meta' ? 'text-meta' : 'text-body',
        failed ? 'text-error' : 'text-ink-900',
        className
      )}
    >
      {failed ? <Icon name="alert" className="mr-1.5 inline-block align-[-0.15em]" /> : null}
      {children}
    </p>
  )
})

/**
 * An outcome and the focus that goes with it: `say(next)` draws `<Outcome ref={ref}>`
 * from `said` and focuses it in the commit that draws it; `clear()` takes it away.
 */
export function useOutcome<T extends { words: string; failed?: boolean }>() {
  const ref = useRef<HTMLParagraphElement>(null)
  const [said, setSaid] = useState<T | null>(null)
  const focusNext = useFocusNext((_: 'outcome') => ref.current)
  const say = useCallback((next: T) => {
    setSaid(next)
    focusNext('outcome')
  }, [focusNext])
  const clear = useCallback(() => setSaid(null), [])
  return { said, say, clear, ref }
}
