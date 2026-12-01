import { cn } from '@/lib/cn'

export interface WordmarkProps {
  /** bar: navigation bars (17px). entry: sign-in and standalone headers (20px). hero: public landing (24px). */
  size?: 'bar' | 'entry' | 'hero'
  className?: string
}

const SIZE_CLASS: Record<NonNullable<WordmarkProps['size']>, string> = {
  bar: 'text-[1.0625rem]',
  entry: 'text-[1.25rem]',
  hero: 'text-[1.5rem]',
}

/**
 * The tool's name. "Open" sits inside a precision open mark: four symmetrical
 * dashed rails meeting in exact corner brackets (pure CSS, zero SVG), optically
 * trimmed to Public Sans's cap-height and descender so the box sits balanced on
 * the baseline with crisp breathing room before "Interviewer".
 */
export function Wordmark({ size = 'bar', className }: WordmarkProps) {
  return (
    <span
      className={cn(
        'inline-flex items-baseline font-sans font-bold leading-none tracking-[-0.018em] text-ink-900 select-none',
        SIZE_CLASS[size],
        className
      )}
    >
      <span className="open-frame mr-[0.28em] inline-block px-[0.32em] pb-[0.2em] pt-[0.13em] leading-none">
        Open
      </span>
      <span>Interviewer</span>
    </span>
  )
}
