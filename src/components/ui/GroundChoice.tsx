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
 * each the colour itself with its name on it, in every theme and on touch.
 * Each is a `segment`: the chosen one carries the bar in the colour's own ink. Every colour
 * offered here has passed the contrast rule, so no choice can fail it. The
 * swatches keep their colours where the system's replace the page's: the
 * colour is what is being chosen.
 */
export function GroundChoice({ legend, hideLegend = false, value, onChange, className }: GroundChoiceProps) {
  const name = useId()
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className={hideLegend ? 'sr-only' : 'mb-1.5'}>
        <Label>{legend}</Label>
      </legend>
      <div className="flex flex-wrap gap-1">
        {GROUNDS.map((ground) => (
            <label
              key={ground}
              data-ground={ground}
              className={cn(
                'swatch segment justify-center px-3 font-sans text-meta font-bold forced-color-adjust-none',
                'has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action'
              )}
            >
              <input
                type="radio"
                name={name}
                value={ground}
                checked={ground === value}
                onChange={() => onChange(ground)}
                className="sr-only"
              />
              <span>{GROUND_WORDS[ground]}</span>
            </label>
        ))}
      </div>
    </fieldset>
  )
}
