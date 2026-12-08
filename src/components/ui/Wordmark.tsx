import Link from 'next/link'
import { cn } from '@/lib/cn'
import { QuoteMark } from './Quote'

export interface WordmarkProps {
  /** bar: navigation bars (17px). hero: public landing (24px). */
  size?: 'bar' | 'hero'
  className?: string
}

const SIZE_CLASS: Record<NonNullable<WordmarkProps['size']>, string> = {
  bar: 'text-[1.0625rem]',
  hero: 'text-[1.5rem]',
}

/**
 * The tool's name after its mark, the open quote: an interview is opened and
 * what follows belongs to the person who speaks. The tool's quote is in ink.
 */
export function Wordmark({ size = 'bar', className }: WordmarkProps) {
  return (
    <span
      className={cn(
        'inline-block whitespace-nowrap font-sans font-semibold leading-none tracking-[-0.02em] text-ink-900 select-none [--quote:var(--ink-900)]',
        SIZE_CLASS[size],
        className
      )}
    >
      <QuoteMark size="sans" />
      <span>OpenInterviewer</span>
    </span>
  )
}

export interface WordmarkLinkProps {
  href: string
  /** This is the page the mark leads to. */
  current?: boolean
  prefetch?: boolean
}

/**
 * The mark as the way home: the one link that takes no action look, since the
 * product's name is not an action. Named for a screen reader by the name it shows.
 */
export function WordmarkLink({ href, current = false, prefetch }: WordmarkLinkProps) {
  return (
    <Link
      href={href}
      prefetch={prefetch}
      aria-label="OpenInterviewer"
      aria-current={current ? 'page' : undefined}
      className="inline-flex min-h-11 items-center md:min-h-10"
    >
      <Wordmark />
    </Link>
  )
}
