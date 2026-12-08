import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface VerbatimProps {
  as?: 'p' | 'h1' | 'h2' | 'div' | 'blockquote' | 'span'
  /**
   * words: a participant's answer (20/30 on a phone, 24/36 on a wide screen). prose: text a person wrote for
   * people to read, such as a consent page (17/28). display: the heading of a
   * participant's page. cover: a study's name on its own colour, in the
   * researcher's frame, on its Overview. shelf: a study's name in a list of
   * studies. running: a study's name over the places where people read and
   * write. Omit to set size yourself.
   */
  size?: 'words' | 'prose' | 'display' | 'cover' | 'shelf' | 'running'
  className?: string
  /** BCP 47 language of the text, when it differs from the page's. */
  lang?: string
  /** A participant's words found in the record: the study's quote hangs in the margin before them. */
  hang?: boolean
  /** -1 on a page's heading that focus moves to when the page opens. */
  tabIndex?: -1
  children: ReactNode
}

const sizeClassName = {
  words: 'text-words',
  prose: 'text-prose',
  display: 'text-display',
  cover: 'text-cover',
  shelf: 'text-shelf',
  running: 'text-running',
} as const

/**
 * Serif: words people write for people. Never the model's words, never the
 * interface. A word too long for its line (a name, an address) breaks rather
 * than widening the page.
 */
export function Verbatim({ as: Tag = 'p', size, className, lang, hang, tabIndex, children }: VerbatimProps) {
  return <Tag className={cn('font-serif wrap-anywhere', hang && 'quote-hang', size && sizeClassName[size], className)} lang={lang} tabIndex={tabIndex}>{children}</Tag>
}
