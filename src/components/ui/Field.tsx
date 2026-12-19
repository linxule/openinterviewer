import { cloneElement, Fragment, isValidElement, useId, type ReactElement, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Icon } from './Icon'
import { Label } from './Label'
import { QuoteMark } from './Quote'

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
  /** A participant's answer: the field opens with the quote, in the study's ink, before their words. */
  opens?: boolean
  children: ReactElement<{ className?: string; id?: string; type?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }>
  className?: string
}

// A control is a light flat field to write on, with a rule under it at 3:1 so
// it reads as a field without its fill (WCAG 1.4.11). Focus thickens that rule
// inward to 3 px in full action ink (globals.css); a field in error turns the
// rule itself to the error ink, and its words carry the alert sign: the control
// is invalid and described by them, so focusing it reads them. Native file
// inputs skip CONTROL and render as an unboxed quiet action.
export const CONTROL =
  'rounded-none border-0 border-b-2 border-ink-400 bg-paper-2 px-3 py-2 text-ink-900 placeholder:text-ink-500'

// A select is as wide as its options; text controls take the width they are given.
const widthClassName = (type: unknown) => (type === 'select' ? 'w-auto min-w-40 max-w-full' : 'w-full')

const voiceClassName = {
  interface: 'font-sans text-body',
  words: 'font-serif text-prose',
} as const

// Words a participant reads, in a textarea, grow with the text.
const growClassName = (type: unknown, voice: 'interface' | 'words') =>
  type === 'textarea' && voice === 'words' ? 'field-sizing-content min-h-[5.5rem]' : undefined

/**
 * A labelled control. The control sits inside the <label>, so the association
 * holds even without htmlFor; htmlFor also sets the control's id.
 */
export function Field({ label, htmlFor, hint, error, voice = 'interface', opens = false, children, className }: FieldProps) {
  let control: ReactNode = children
  const errorId = useId()

  if (isValidElement(children)) {
    if (children.type === Fragment) {
      if (process.env.NODE_ENV !== 'production') {
        console.warn(
          'Field: a Fragment child cannot receive the injected id/className — wrap the control in a single element instead.'
        )
      }
    } else {
      const isFile = children.props.type === 'file'
      control = cloneElement(children, {
        id: htmlFor ?? children.props.id,
        'aria-invalid': error ? true : children.props['aria-invalid'],
        'aria-describedby': error ? errorId : children.props['aria-describedby'],
        className: isFile
          ? children.props.className
          : cn(
              CONTROL,
              widthClassName(children.type),
              voiceClassName[voice],
              growClassName(children.type, voice),
              opens && 'pl-11',
              error ? 'border-error' : undefined,
              children.props.className
            ),
      })
    }
  }

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="flex flex-col items-start gap-1.5">
        <Label>{label}</Label>
        {opens ? (
          <span className="relative block w-full">
            <QuoteMark size="field" />
            {control}
          </span>
        ) : control}
      </label>
      {error ? (
        <p id={errorId} className="font-sans text-meta font-bold text-error">
          <Icon name="alert" className="mr-1.5 inline-block align-[-0.15em]" />
          {error}
        </p>
      ) : hint ? (
        <p className="font-sans text-meta text-ink-500">{hint}</p>
      ) : null}
    </div>
  )
}
