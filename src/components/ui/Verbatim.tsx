import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface VerbatimProps {
  as?: 'p' | 'h1' | 'h2' | 'div' | 'blockquote' | 'span'
  /**
   * words: a participant's answer (19/31). prose: text a person wrote for
   * people to read, such as a consent page (17/28). display: the heading of a
   * participant's page. Omit to set size yourself.
   */
  size?: 'words' | 'prose' | 'display'
  className?: string
  /** BCP 47 language of the text, when it differs from the page's. */
  lang?: string
  children: ReactNode
}

const sizeClassName = {
  words: 'text-words',
  prose: 'text-prose',
  display: 'text-display',
} as const

/** Serif: words people write for people. Never the model's words, never the interface. */
export function Verbatim({ as: Tag = 'p', size, className, lang, children }: VerbatimProps) {
  return <Tag className={cn('font-serif', size && sizeClassName[size], className)} lang={lang}>{children}</Tag>
}
