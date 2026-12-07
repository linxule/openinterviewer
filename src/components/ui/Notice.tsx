import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface NoticeProps extends Omit<HTMLAttributes<HTMLDivElement>, 'role'> {
  tone?: 'neutral' | 'error'
  /**
   * Spoken as it appears, for a notice that arrives while the person is busy
   * elsewhere (a participant writing): a status, or an alert when it failed.
   * A notice that answers the person's own action takes focus instead.
   */
  live?: boolean
  /** The one or two things the person can do about it, set after the words. */
  actions?: ReactNode
  children: ReactNode
}

/**
 * The one notice on a screen: the thing that stops the person, said as a
 * sentence, with what they can do about it. Everything else is a sentence in
 * place. It is the opposite page set into this one: ink where the paper was
 * (paper where the ink was, in Night), so it is the tool raising its voice
 * and cannot be taken for a field to write in. What failed carries a bar of
 * the error ink at its edge and is set bold.
 */
export function Notice({ tone = 'neutral', live = false, actions, children, className, ...props }: NoticeProps) {
  const failed = tone === 'error'
  return (
    <div
      role={live ? (failed ? 'alert' : 'status') : undefined}
      data-surface="ink"
      data-tone={tone}
      className={cn(
        'bg-paper-0 px-5 py-4 font-sans text-body text-ink-900',
        failed ? 'border-l-8 border-error font-bold' : 'font-medium',
        className
      )}
      {...props}
    >
      {children}
      {actions ? <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">{actions}</div> : null}
    </div>
  )
}
