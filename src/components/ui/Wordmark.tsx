import { cn } from '@/lib/cn'

/**
 * The tool's name. "Open" sits in an open mark: the dashed outline of a mark
 * not yet made, with nothing in it. The colour on a study is put there by
 * the people who read it, never by the tool.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('font-sans text-[1.0625rem] font-extrabold leading-none tracking-tight text-ink-900', className)}>
      <span className="mr-[0.14em] inline-block border-[1.5px] border-dashed border-ink-900 px-[0.22em] py-[0.2em]">Open</span>
      Interviewer
    </span>
  )
}
