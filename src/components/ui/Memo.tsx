import type { ReactNode } from 'react'
import { Time } from './Time'

export interface MemoProps {
  /** The author's current name. */
  author: string
  at: number
  editedAt?: number | null
  /** Edit and Delete, for the author only. */
  actions?: ReactNode
  /** Plain text, as written. */
  children: string
}

/**
 * A person's note: their name and the date, then their words in serif. A memo
 * is a person writing for people, so it sits in the same face as the words it
 * is about, never in the model's.
 */
export function Memo({ author, at, editedAt, actions, children }: MemoProps) {
  return (
    <div>
      <p className="font-sans text-meta text-ink-500">
        <span className="font-medium text-ink-900">{author}</span> · <Time at={at} />
        {editedAt ? ' · edited' : null}
      </p>
      <p className="mt-1 whitespace-pre-wrap font-serif text-prose text-ink-900">{children}</p>
      {actions ? <div className="mt-1 flex gap-x-3">{actions}</div> : null}
    </div>
  )
}
