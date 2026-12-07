import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'
import type { Ground as GroundName } from '@/lib/protocol/ground'

export interface GroundProps extends HTMLAttributes<HTMLElement> {
  /**
   * The study's colour, only where no study surrounds the block (a shelf, the
   * landing page, a draft's own colour). Inside a study's frame or page the
   * block takes that study's colour, so it is never said twice.
   */
  ground?: GroundName
  /**
   * field: the colour itself, for a block a person finds their way by.
   * wash: the colour pale, for a block people read and write on.
   * ink: the tool's own dark block, for what the tool says.
   */
  tone?: 'field' | 'wash' | 'ink'
  as?: 'div' | 'li' | 'section' | 'article'
  /** Run the block's colour to both sides of the sheet it is on, keeping its words at the sheet's measure. */
  bleed?: boolean
}

/**
 * A block of a study's colour, with the ink that reads on it: a study's tile
 * on a shelf, or anything else that should say whose it is before a word is
 * read. Every part inside it is drawn for the block.
 */
export function Ground({ ground, tone = 'field', as: Tag = 'div', bleed = false, className, ...props }: GroundProps) {
  return <Tag data-ground={ground} data-surface={tone} className={cn('bg-paper-0 text-ink-900', bleed && 'bleed', className)} {...props} />
}
