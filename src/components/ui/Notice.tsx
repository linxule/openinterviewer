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

const toneBorder: Record<NonNullable<NoticeProps['tone']>, string> = {
  neutral: 'border-ink-900',
  error: 'border-error',
  success: 'border-success',
}

/**
 * The one notice on a screen: the thing that stops the person, said as a
 * sentence, with what they can do about it. Everything else is a sentence in
 * place.
 */
export function Notice({ tone = 'neutral', eyebrow, actions, children, className, ...props }: NoticeProps) {
  return (
    <div
      className={cn('border-l-2 bg-paper-2 px-4 py-3 font-sans text-body text-ink-900', toneBorder[tone], className)}
      {...props}
    >
      {eyebrow ? <Label>{eyebrow}</Label> : null}
      {children}
      {actions ? <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}
