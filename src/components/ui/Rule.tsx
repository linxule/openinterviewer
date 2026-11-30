import { forwardRef, type HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export interface RuleProps extends HTMLAttributes<HTMLHRElement> {
  strong?: boolean
}

export const Rule = forwardRef<HTMLHRElement, RuleProps>(function Rule(
  { strong = false, className, ...props },
  ref
) {
  return (
    <hr
      ref={ref}
      className={cn('border-0 border-ink-900', strong ? 'border-t-4' : 'border-t-2', className)}
      {...props}
    />
  )
})
