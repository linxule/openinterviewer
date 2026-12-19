'use client'

import { useEffect, useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Label } from './Label'
import { Outcome } from './Outcome'
import { Verbatim } from './Verbatim'

export interface ChoiceProps<T extends string> {
  legend: string
  value: T
  options: readonly { value: T; label: string; lang?: string }[]
  onChange: (value: T) => void
  hideLegend?: boolean
  className?: string
}

/**
 * One of two to six, drawn as segments (`segment`): radio buttons
 * underneath, so arrow keys and screen readers work as they do for any radio
 * group. The chosen one is bold over a bar; the others are quieter ink.
 */
export function Choice<T extends string>({ legend, value, options, onChange, hideLegend = false, className }: ChoiceProps<T>) {
  const name = useId()
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}>
        <Label>{legend}</Label>
      </legend>
      <div className="inline-flex flex-wrap gap-x-6 gap-y-1">
        {options.map((option) => (
            <label
              key={option.value}
              lang={option.lang}
              className="segment px-0.5 font-sans text-body font-medium text-ink-500 hover:text-ink-900 has-[:checked]:text-ink-900"
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={option.value === value}
                onChange={() => onChange(option.value)}
                className="sr-only"
              />
              {option.label}
            </label>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * Words that are missing: a dashed outline with nothing in it, the system's
 * sign for a mark not yet made, in the researcher's frame and never on a
 * participant's page. "No French text for this block."
 */
export function Gap({ children, lang }: { children: ReactNode; lang?: string }) {
  return (
    <p lang={lang} className="border-l-2 border-dashed border-ink-500 py-0.5 pl-3 font-sans text-meta font-medium text-ink-500">
      {children}
    </p>
  )
}

export interface ActionBarProps {
  /** Where the draft stands ("Changes to 1 block, not saved"), spoken politely as it changes. */
  status: ReactNode
  /**
   * What the last action did ("Saved as version 2."). When it changes, focus
   * lands on it and the live status stays quiet, so it is heard once. Clear it
   * (null) when the person changes something again.
   */
  outcome?: string | null
  children: ReactNode
  className?: string
}

/**
 * The bar that stays at the bottom of a long document while there is
 * something to do with it: one sentence of state, then the actions. It is the
 * study's field again, edge to edge, so unsaved work cannot be overlooked;
 * in Night it is the night sheet under a bar of the study's ink. After an
 * action, focus lands on the sentence that says what happened.
 *
 * It sticks to the bottom of what holds it, so a place renders it directly in
 * the document's column, never inside a wrapper of its own. While it is
 * shown, the page keeps its real height clear when focus scrolls a control
 * into view, however many lines its sentence wraps to.
 */
export function ActionBar({ status, outcome = null, children, className }: ActionBarProps) {
  const outcomeRef = useRef<HTMLParagraphElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (outcome) outcomeRef.current?.focus()
  }, [outcome])
  useEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const observer = new ResizeObserver(() => root.style.setProperty('--action-bar-height', `${bar.offsetHeight}px`))
    observer.observe(bar)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--action-bar-height')
    }
  }, [])
  return (
    <div ref={barRef} data-surface="wash" data-action-bar="" className={cn('bleed sticky bottom-0 z-10 bg-paper-0', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
        <div className="font-sans text-body font-semibold text-ink-900">
          <p role="status" className={outcome ? 'sr-only' : undefined}>
            {outcome ? null : status}
          </p>
          {outcome ? (
            <Outcome ref={outcomeRef}>
              {outcome}
            </Outcome>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">{children}</div>
      </div>
    </div>
  )
}

export interface ChoiceListOption<T extends string> {
  value: T
  label: string
  /** A few words on what it is: "Balanced capability and speed". */
  description?: string
  lang?: string
}

export interface ChoiceListProps<T extends string> {
  legend: string
  hideLegend?: boolean
  value: T | null
  onChange: (value: T) => void
  /** Options under named groups ("Google Gemini"), or one unnamed group. */
  groups: readonly { label?: string; options: readonly ChoiceListOption<T>[] }[]
  /** After the options: what follows from the choice, such as a field for a model not listed. */
  children?: ReactNode
  className?: string
}

/**
 * One of many, or options that need a sentence: a vertical list of radio
 * buttons, grouped, each with its description. One radio group across all
 * groups, so arrow keys move through every option.
 */
export function ChoiceList<T extends string>({ legend, hideLegend = false, value, onChange, groups, children, className }: ChoiceListProps<T>) {
  const name = useId()
  return (
    <fieldset className={cn('min-w-0 space-y-4 font-sans', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}>
        <Label>{legend}</Label>
      </legend>
      {groups.map((group, index) => {
        const options = (
          <ul>
            {group.options.map((option) => {
              const checked = option.value === value
              return (
                <li key={option.value}>
                  <label lang={option.lang} className="flex min-h-11 cursor-pointer items-baseline gap-3 py-1 md:min-h-9">
                    <input
                      type="radio"
                      name={name}
                      value={option.value}
                      checked={checked}
                      onChange={() => onChange(option.value)}
                      className="size-4 translate-y-0.5 accent-action"
                    />
                    <span className="min-w-0">
                      <span className={cn('text-body text-ink-900', checked && 'font-bold')}>{option.label}</span>
                      {option.description ? <span className="text-meta text-ink-500"> · {option.description}</span> : null}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )
        return group.label ? (
          <fieldset key={group.label} className="min-w-0">
            <legend className="text-meta font-bold text-ink-900">{group.label}</legend>
            {options}
          </fieldset>
        ) : (
          <div key={index}>{options}</div>
        )
      })}
      {children}
    </fieldset>
  )
}

export interface AnswerChoiceProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode
}

/**
 * A selectable prose answer (used in the scripted demo): set in serif against
 * a quiet paper fill with a left rule that thickens on hover without shifting
 * text, so it reads as a passage to pick rather than a text field.
 */
export function AnswerChoice({ children, className, ...props }: AnswerChoiceProps) {
  return (
    <button
      type="button"
      className={cn(
        'min-h-11 w-full border-l-2 border-ink-400 bg-paper-1 py-3 pl-4 pr-4 text-left transition-colors hover:border-l-[6px] hover:border-ink-900 hover:pl-3',
        className
      )}
      {...props}
    >
      <Verbatim as="span" size="prose" className="text-ink-900">
        {children}
      </Verbatim>
    </button>
  )
}
