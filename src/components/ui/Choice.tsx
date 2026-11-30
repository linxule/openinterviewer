'use client'

import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Label } from './Label'

export interface ChoiceProps<T extends string> {
  legend: string
  value: T
  options: readonly { value: T; label: string; lang?: string }[]
  onChange: (value: T) => void
  hideLegend?: boolean
  className?: string
}

/**
 * One of two to six, drawn as segments: radio buttons underneath, so arrow
 * keys and screen readers work as they do for any radio group.
 */
export function Choice<T extends string>({ legend, value, options, onChange, hideLegend = false, className }: ChoiceProps<T>) {
  const name = useId()
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}>
        <Label>{legend}</Label>
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const checked = option.value === value
          return (
            <label
              key={option.value}
              lang={option.lang}
              className={cn(
                'flex min-h-11 cursor-pointer items-center rounded-sm border px-3 font-sans text-body md:min-h-9',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action',
                checked ? 'border-ink-900 bg-paper-2 font-medium text-ink-900' : 'border-ink-400 text-ink-700 hover:bg-paper-2'
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={checked}
                onChange={() => onChange(option.value)}
                className="sr-only"
              />
              {option.label}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * Words that are missing: an outlined line in the researcher's frame, never
 * on a participant's page. "No French text for this block."
 */
export function Gap({ children, lang }: { children: ReactNode; lang?: string }) {
  return (
    <p lang={lang} className="rounded-sm border border-dashed border-ink-400 px-3 py-2 font-sans text-meta text-ink-500">
      {children}
    </p>
  )
}

/**
 * The bar that stays at the bottom of a long document while there is
 * something to do with it: one sentence of state, then the actions.
 */
export function ActionBar({ status, children }: { status: ReactNode; children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 border-t border-ink-300 bg-paper-0">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
        <p role="status" className="font-sans text-meta text-ink-500">
          {status}
        </p>
        <div className="flex flex-wrap gap-2">{children}</div>
      </div>
    </div>
  )
}
