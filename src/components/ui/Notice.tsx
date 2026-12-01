import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Label } from './Label'

export interface NoticeProps extends HTMLAttributes<HTMLDivElement> {
  /** `success` is retired with its hue; only the 5.x participant synthesis page still passes it. */
  tone?: 'neutral' | 'error' | 'success'
  /** Retired: a notice is a sentence. Kept for the 5.x screens until they are replaced. */
  eyebrow?: ReactNode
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
export function Notice({ tone = 'neutral', eyebrow, actions, children, className, ...props }: NoticeProps) {
  const failed = tone === 'error'
  return (
    <div
      data-surface="ink"
      data-tone={tone}
      className={cn(
        'bg-paper-0 px-5 py-4 font-sans text-body text-ink-900',
        failed ? 'border-l-8 border-error font-bold' : 'font-medium',
        className
      )}
      {...props}
    >
      {eyebrow ? <Label>{eyebrow}</Label> : null}
      {children}
      {actions ? <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">{actions}</div> : null}
    </div>
  )
}
