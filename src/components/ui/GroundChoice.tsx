'use client'

import { useId } from 'react'
import { cn } from '@/lib/cn'
import { GROUNDS, type Ground } from '@/lib/protocol/ground'
import { GROUND_WORDS } from './grounds'
import { Label } from './Label'

export interface GroundChoiceProps {
  /** "Colour". */
  legend: string
  hideLegend?: boolean
  /** The study's colour now: its stored choice, or the one it was given. */
  value: Ground
  onChange: (ground: Ground) => void
  className?: string
}

/**
 * The study's colour, chosen from the palette: one radio group of swatches,
 * each the colour itself with its name on it, in every theme. Every colour
 * offered here has passed the contrast rule, so no choice can fail it.
 */
export function GroundChoice({ legend, hideLegend = false, value, onChange, className }: GroundChoiceProps) {
  const name = useId()
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}>
        <Label>{legend}</Label>
      </legend>
      <div className="flex flex-wrap gap-1">
        {GROUNDS.map((ground) => {
          const checked = ground === value
          return (
            <label
              key={ground}
              data-ground={ground}
              className={cn(
                'swatch flex min-h-11 cursor-pointer items-center justify-center font-sans text-meta font-bold',
                'has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action',
                checked ? 'px-4 underline decoration-2 underline-offset-4' : 'w-11 hover:w-auto hover:px-4 [&:not(:hover)>span]:sr-only'
              )}
            >
              <input
                type="radio"
                name={name}
                value={ground}
                checked={checked}
                onChange={() => onChange(ground)}
                className="sr-only"
              />
              <span>{GROUND_WORDS[ground]}</span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
