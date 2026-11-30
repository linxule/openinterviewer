import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

/** The page's width and side gutters: 16 pixels on a phone. */
export function Page({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mx-auto max-w-264 px-4 sm:px-8 lg:px-12', className)} {...props} />
}

/** The reading measure, for documents. Never for registers. */
export function Measure({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('max-w-measure', className)} {...props} />
}
