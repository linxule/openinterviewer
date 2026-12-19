import Link from 'next/link'
import { forwardRef, type ButtonHTMLAttributes, type ComponentProps } from 'react'
import { cn } from '@/lib/cn'
import { Icon } from './Icon'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary: the one thing this screen is for (the only solid button slab).
   * quiet: secondary actions, set as bold underlined words with no box.
   * text: compact controls inside a row (move, remove, add).
   * cell: compact tabular number inside a matrix; un-underlined at rest,
   * underlined on hover, bold over a bar when `aria-pressed="true"`.
   * destructive: the confirm button of an in-place confirmation, bold
   * underlined in error ink with the warning sign before its words.
   */
  variant?: 'primary' | 'quiet' | 'text' | 'cell' | 'destructive'
  /**
   * Its request is running (with Keep, Change and Remove sharing one, each of
   * them): it is busy, keeps focus, takes the not-now look and ignores presses
   * until the reply. Words ("Saving…") stand in for its label while it runs;
   * a place never swaps the label itself. `disabled` is for "not now" with
   * nothing of its own running: an empty field, or Cancel beside a running Save.
   * A control that can turn not-now while it holds focus takes `aria-disabled`
   * instead: the same look, ignoring presses, keeping focus, not busy.
   */
  pending?: boolean | string
}

/** The look of a text action, shared by a text Button and a TextLink. */
export const TEXT_ACTION = '-mx-1 px-1 text-meta font-semibold text-action hover:decoration-2'

/** The look of a quiet action, shared by quiet Buttons and navigation links that act beside a primary control. */
export const QUIET_ACTION =
  '-mx-1 px-1 text-body font-bold text-ink-900 underline decoration-2 underline-offset-[0.3em] hover:decoration-[3px]'

const BOX = 'inline-flex min-h-11 items-center justify-center gap-2 font-sans transition-colors md:min-h-10'
const PRIMARY = 'border-2 border-action bg-action px-5 text-body font-bold text-paper-1'
const PRIMARY_HOVER = 'hover:bg-paper-1 hover:text-action'

/** Standalone class string for an anchor or Next Link styled as a quiet action (no box). */
export const QUIET_LINK = cn(BOX, QUIET_ACTION)

/** Standalone class string for an anchor or Next Link that is the one thing its page is for. */
export const PRIMARY_LINK = cn(BOX, PRIMARY, PRIMARY_HOVER)

/** The primary button as a preview shows it: the same slab, on a page nobody can press. */
export const PRIMARY_LOOK = cn(BOX, PRIMARY)

const variantClassName: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary: cn(PRIMARY, PRIMARY_HOVER),
  quiet: QUIET_ACTION,
  // The padding widens the target; the negative margin keeps the words on the column's edge.
  text: TEXT_ACTION,
  cell: '-mx-1 px-1 text-meta font-semibold text-ink-900 tabular-nums underline-offset-[0.22em] hover:underline hover:decoration-2',
  destructive:
    '-mx-1 px-1 text-body font-bold text-error underline decoration-error decoration-2 underline-offset-[0.3em] hover:decoration-[3px]',
}

/** Not now: no fill, no underline, no box, quiet ink; GrayText in forced colours, as a disabled control is. */
const NOT_NOW =
  'cursor-not-allowed border-0 bg-transparent mx-0 px-0 font-medium text-ink-500 no-underline hover:bg-transparent hover:text-ink-500 hover:no-underline forced-colors:text-[GrayText]'

/**
 * A button, printed without wireframe boxes: solid ink is the one thing the
 * screen is for; bold underlined ink is everything else; compact underlined
 * words sit inside rows; destructive confirmation is bold underlined error ink
 * with the warning sign before its words so it reads without colour too.
 * Disabled means "not now" (nothing to save) and pending means its request is
 * running; both drop its fill and underline to quiet ink with no box and no
 * dashes, since a dash says nobody has stood behind something yet. Pending
 * says what is running in its place and keeps focus where the person pressed.
 * Something a person may never do is not rendered. A `text` or `cell` button
 * with `aria-pressed` is, pressed, the chosen one: bold over a bar, not
 * underlined (globals.css).
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'quiet', pending = false, className, children, onClick, ...props },
  ref
) {
  const held = Boolean(pending) || props['aria-disabled'] === true || props['aria-disabled'] === 'true'
  return (
    <button
      ref={ref}
      data-cell={variant === 'cell' ? '' : undefined}
      className={cn(BOX, variantClassName[variant], className, (held || props.disabled) && NOT_NOW)}
      {...props}
      aria-disabled={held ? true : undefined}
      aria-busy={pending ? true : undefined}
      // A press while held, by pointer, key or a form's Enter, does nothing: no second request.
      onClick={held ? (event) => event.preventDefault() : onClick}
    >
      {variant === 'destructive' ? <Icon name="alert" size={18} /> : null}
      {typeof pending === 'string' ? pending : children}
    </button>
  )
})

/** Standalone class string for an anchor that is a text action, such as a sign-out address outside the app. */
export const TEXT_LINK = cn('inline-flex min-h-11 items-center font-sans md:min-h-9', TEXT_ACTION)

/** Where a row or a section heading leads ("All interviews"): a link that looks like a text action. */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn(TEXT_LINK, className)} {...props} />
}

/**
 * A link inside a sentence or a heading: the words keep the size and weight
 * of what they sit in and carry the action's underline, thicker under the
 * pointer. It takes no box of its own, so a line of prose keeps its height.
 */
export function InlineLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn('text-action hover:decoration-2', className)} {...props} />
}

/** The first thing a keyboard reaches: hidden until it has focus, then a link to the page's main region. */
export function SkipLink({ href, children }: { href: `#${string}`; children: string }) {
  return (
    <a
      href={href}
      className="sr-only font-sans text-body text-action focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:bg-paper-1 focus:px-3 focus:py-2"
    >
      {children}
    </a>
  )
}
