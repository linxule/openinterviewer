import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

/** A field's label or a table's head, in small bold type: nothing else. */
export function Label({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('font-sans text-label text-ink-700', className)} {...props} />
}
