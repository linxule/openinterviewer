import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

/** The small capital label: field labels and table heads, nothing else. */
export function Label({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('font-sans text-label uppercase text-ink-500', className)} {...props} />
}
