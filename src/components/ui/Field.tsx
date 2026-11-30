import { cloneElement, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Label } from './Label'

export interface FieldProps {
  label: string
  htmlFor?: string
  hint?: string
  error?: string
  /**
   * `words` sets the control in the serif of the text it edits: words a
   * participant will read, so the text keeps its face when a row opens.
   */
  voice?: 'interface' | 'words'
  children: ReactElement<{ className?: string; id?: string }>
  className?: string
}

const controlClassName =
  'w-full rounded-sm border border-ink-400 bg-paper-2 px-3 py-2 text-ink-900 placeholder:text-ink-500'

const voiceClassName = {
  interface: 'font-sans text-body',
  words: 'font-serif text-prose field-sizing-content min-h-[5.5rem]',
} as const

/**
 * A labelled control. The control sits inside the <label>, so the association
 * holds even without htmlFor; htmlFor also sets the control's id.
 */
export function Field({ label, htmlFor, hint, error, voice = 'interface', children, className }: FieldProps) {
  let control: ReactNode = children

  if (isValidElement(children)) {
    if (children.type === Fragment) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn(
          'Field: a Fragment child cannot receive the injected id/className — wrap the control in a single element instead.'
        )
      }
    } else {
      control = cloneElement(children, {
        id: htmlFor ?? children.props.id,
        className: cn(controlClassName, voiceClassName[voice], children.props.className),
      })
    }
  }

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="flex flex-col gap-1.5">
        <Label>{label}</Label>
        {control}
      </label>
      {error ? (
        <p className="font-sans text-meta text-error">{error}</p>
      ) : hint ? (
        <p className="font-sans text-meta text-ink-500">{hint}</p>
      ) : null}
    </div>
  )
}
