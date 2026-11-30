import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface DisclosureProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode
  children: ReactNode
}

/**
 * The filled ochre band: this is a preview, a practice or synthetic. It keeps
 * interruptive weight on purpose and has no dismiss.
 */
export function Disclosure({ title, children, className, ...props }: DisclosureProps) {
  return (
    <div
      role="note"
      className={cn('bg-disclosure px-4 py-3 font-sans text-body font-medium text-disclosure-ink', className)}
      {...props}
    >
      {title ? <strong className="font-semibold">{title} </strong> : null}
      {children}
    </div>
  )
}
