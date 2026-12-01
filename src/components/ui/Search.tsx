'use client'

import { useId, useState, type FormEvent } from 'react'
import { cn } from '@/lib/cn'
import { Button } from './Button'
import { Label } from './Label'

export interface SearchFieldProps {
  /** Names the field and the search landmark: "Search interviews". */
  label: string
  /** What can be typed, as a hint below: "A number, a participant’s reference, or words". */
  hint?: string
  defaultValue?: string
  onSearch: (words: string) => void
  /** What matched, in words, announced: "2 interviews match P-7Q4". */
  status?: string
  className?: string
}

/**
 * A search a person submits: a named search landmark, a labelled field, a
 * Search button, and the result said in words. It never picks one match for
 * the person.
 */
export function SearchField({ label, hint, defaultValue = '', onSearch, status, className }: SearchFieldProps) {
  const id = useId()
  const [words, setWords] = useState(defaultValue)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSearch(words.trim())
  }
  return (
    <form role="search" aria-label={label} onSubmit={submit} className={cn('font-sans', className)}>
      <label htmlFor={id} className="mb-1.5 block">
        <Label>{label}</Label>
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="search"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="min-h-11 w-full min-w-0 rounded-none border-0 border-b border-ink-900 bg-paper-2 px-3 text-body text-ink-900 focus:border-b-2 md:min-h-10"
        />
        <Button type="submit">Search</Button>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-meta text-ink-500">
          {hint}
        </p>
      ) : null}
      <p role="status" className="mt-2 text-meta text-ink-700 empty:mt-0">
        {status}
      </p>
    </form>
  )
}
