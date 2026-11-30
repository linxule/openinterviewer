import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'
import type { Ground as GroundName } from '@/lib/protocol/ground'

export interface GroundProps extends HTMLAttributes<HTMLElement> {
  /** The study's colour: its stored choice, or `groundOf(studyId)`. */
  ground: GroundName
  as?: 'div' | 'li' | 'section' | 'article'
}

/**
 * A study's colour as a flat field, with the ink that reads on it: a study's
 * row in a list of studies, or anything else that should say whose it is
 * before a word is read. Every part inside it is drawn for the field.
 */
export function Ground({ ground, as: Tag = 'div', className, ...props }: GroundProps) {
  return <Tag data-ground={ground} data-surface="field" className={cn('bg-paper-0 text-ink-900', className)} {...props} />
}
