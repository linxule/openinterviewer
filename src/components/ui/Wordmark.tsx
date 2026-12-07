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
