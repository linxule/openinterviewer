import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary: the one thing this screen is for. quiet: everything else.
   * text: a control inside a row (move, remove, add). destructive: the
   * confirm button of an in-place confirmation that deletes or ends.
   */
  variant?: 'primary' | 'quiet' | 'text' | 'destructive'
}

const variantClassName: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'rounded-sm border border-action bg-action px-4 text-body text-paper-1 hover:bg-action/90',
  quiet: 'rounded-sm border border-ink-400 px-4 text-body text-ink-900 hover:bg-paper-2',
  text: 'rounded-xs px-1 text-meta text-action underline-offset-4 hover:underline',
  destructive: 'rounded-sm border border-error bg-error px-4 text-body text-paper-1 hover:bg-error/90',
}

/**
 * A button. Disabled means "not now" (nothing to save, a request running) and
 * looks quiet, not faded; something a person may never do is not rendered.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'quiet', className, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-2 font-sans font-medium transition-colors md:min-h-9',
        variantClassName[variant],
        'disabled:cursor-not-allowed disabled:border-ink-300 disabled:bg-transparent disabled:text-ink-500 disabled:no-underline',
        className
      )}
      {...props}
    />
  )
})
