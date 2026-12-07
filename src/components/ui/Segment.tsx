import Link from 'next/link'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

/** Where a control leads: a link to somewhere else, or a button that opens it in place. */
export type Destination = { href: string; onSelect?: never } | { href?: never; onSelect: () => void }

export type SegmentProps = Destination & {
  /** This is the place or view on screen now. */
  current: boolean
  children: ReactNode
  /** The words' size and ink; the marks are the segment's. */
  className?: string
  'data-testid'?: string
}

/**
 * One of a few places or views, the current one bold over a bar
 * (`segment`): a study's places, the demo's two sides, the Installation
 * place. A link when it leads to another page, a button when it switches a
 * view in place.
 */
export function Segment({ href, onSelect, current, children, className, ...rest }: SegmentProps) {
  const props = { 'aria-current': current ? ('page' as const) : undefined, className: cn('segment', className), ...rest }
  return href !== undefined
    ? <Link href={href} {...props}>{children}</Link>
    : <button type="button" onClick={onSelect} {...props}>{children}</button>
}
