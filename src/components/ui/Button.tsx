import Link from 'next/link'
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps } from 'react'
import { cn } from '@/lib/cn'
import { Icon } from './Icon'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary: the one thing this screen is for. quiet: everything else.
   * text: a control inside a row (move, remove, add). destructive: the
   * confirm button of an in-place confirmation that deletes or ends.
   */
  variant?: 'primary' | 'quiet' | 'text' | 'destructive'
}

/** The look of a text action, shared by a text Button and a TextLink. */
export const TEXT_ACTION = '-mx-1 px-1 text-meta font-semibold text-action hover:decoration-2'

const variantClassName: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'border-2 border-action bg-action px-5 text-body font-bold text-paper-1 hover:bg-paper-1 hover:text-action',
  quiet: 'border border-ink-900 px-4 text-body font-semibold text-ink-900 hover:bg-ink-900 hover:text-paper-1',
  // The padding widens the target; the negative margin keeps the words on the column's edge.
  text: TEXT_ACTION,
  destructive: 'border-[1.5px] border-error px-4 text-body font-bold text-error hover:underline hover:decoration-2 hover:underline-offset-4',
}

/**
 * A button, printed: solid ink is the one thing the screen is for; an ink
 * outline is the rest; underlined words are a control inside a row. Under
 * the pointer, solid and outline turn to their negative; the one that deletes
 * underlines its words instead. The one that deletes is outlined
 * and worded in the error ink, with the warning sign before its words, so it
 * is told apart without colour too; red is only ever ink, never a field.
 * Disabled means "not now" (nothing to save, a request running): it loses its
 * fill and its ink and its edge goes dashed (a text action's underline goes
 * dashed), the system's sign for what is not yet, so it reads on a study's
 * colour too, where every ink is one; it keeps its place. Something a person may never do is not rendered.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'quiet', className, children, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-2 font-sans transition-colors md:min-h-10',
        variantClassName[variant],
        'disabled:cursor-not-allowed disabled:font-medium disabled:text-ink-500 disabled:hover:text-ink-500',
        variant === 'text'
          ? 'disabled:bg-transparent disabled:no-underline disabled:hover:bg-transparent'
          : 'disabled:border disabled:border-ink-400/50 disabled:bg-paper-2 disabled:no-underline disabled:hover:bg-paper-2',
        className
      )}
      {...props}
    >
      {variant === 'destructive' ? <Icon name="alert" size={18} /> : null}
      {children}
    </button>
  )
})

/** Where a row or a section heading leads ("All interviews"): a link that looks like a text action. */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={cn('inline-flex min-h-11 items-center font-sans md:min-h-9', TEXT_ACTION, className)}
      {...props}
    />
  )
}
