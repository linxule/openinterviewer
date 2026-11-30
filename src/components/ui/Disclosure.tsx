import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface DisclosureProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode
  children: ReactNode
}

/**
 * This is a preview, a practice or synthetic: said inside a heavy dashed
 * outline, the system's sign for something nobody stands behind yet. It
 * cannot be taken for the screen's notice, which is solid, and it has no
 * dismiss. It stands on the sheet's own ground, so it can stay over a page
 * that scrolls under it.
 */
export function Disclosure({ title, children, className, ...props }: DisclosureProps) {
  return (
    <div
      role="note"
      className={cn('border-[3px] border-dashed border-disclosure bg-paper-0 px-4 py-3 font-sans text-body font-semibold text-ink-900', className)}
      {...props}
    >
      {title ? <strong className="font-bold">{title} </strong> : null}
      {children}
    </div>
  )
}
