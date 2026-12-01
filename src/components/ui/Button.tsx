import Link from 'next/link'
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps } from 'react'
import { cn } from '@/lib/cn'
import { Icon } from './Icon'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary: the one thing this screen is for (the only solid button slab).
   * quiet: secondary actions, set as bold underlined words with no box.
   * text: compact controls inside a row (move, remove, add).
   * destructive: the confirm button of an in-place confirmation, bold
   * underlined in error ink with the warning sign before its words.
   */
  variant?: 'primary' | 'quiet' | 'text' | 'destructive'
}

/** The look of a text action, shared by a text Button and a TextLink. */
export const TEXT_ACTION = '-mx-1 px-1 text-meta font-semibold text-action hover:decoration-2'

/** The look of a quiet action, shared by quiet Buttons and navigation links that act beside a primary control. */
export const QUIET_ACTION =
  '-mx-1 px-1 text-body font-bold text-ink-900 underline decoration-2 underline-offset-[0.3em] hover:decoration-[3px]'

/** Standalone class string for an anchor or Next Link styled as a quiet action (no box). */
export const QUIET_LINK = cn(
  'inline-flex min-h-11 items-center justify-center gap-2 font-sans transition-colors md:min-h-10',
  QUIET_ACTION
)

const variantClassName: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: 'border-2 border-action bg-action px-5 text-body font-bold text-paper-1 hover:bg-paper-1 hover:text-action',
  quiet: QUIET_ACTION,
  // The padding widens the target; the negative margin keeps the words on the column's edge.
  text: TEXT_ACTION,
  destructive:
    '-mx-1 px-1 text-body font-bold text-error underline decoration-error decoration-2 underline-offset-[0.3em] hover:decoration-[3px]',
}

/**
 * A button, printed without wireframe boxes: solid ink is the one thing the
 * screen is for; bold underlined ink is everything else; compact underlined
 * words sit inside rows; destructive confirmation is bold underlined error ink
 * with the warning sign before its words so it reads without colour too.
 * Disabled means "not now" (nothing to save, a request running): it drops its
 * fill and underline to quiet ink with no box and no dashes, reserving dashes
 * for the open mark and model suggestions. Something a person may never do is
 * not rendered.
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
        'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:px-0 disabled:font-medium disabled:text-ink-500 disabled:no-underline disabled:hover:bg-transparent disabled:hover:text-ink-500',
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
