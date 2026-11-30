'use client'

import { useId } from 'react'

const FORMATS = {
  date: { day: 'numeric', month: 'short', year: 'numeric' },
  datetime: { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>

export interface TimeProps {
  /** Milliseconds since the epoch. */
  at: number
  format?: keyof typeof FORMATS
}

/**
 * A moment in the reader's own locale and time zone. The server's rendering is
 * replaced before the first paint by an inline script, so a hard load never
 * flashes the server's format; a client render formats directly.
 */
export function Time({ at, format = 'date' }: TimeProps) {
  const id = useId()
  const options = FORMATS[format]
  return (
    <>
      <time id={id} dateTime={new Date(at).toISOString()} suppressHydrationWarning>
        {new Intl.DateTimeFormat(undefined, options).format(at)}
      </time>
      <script
        type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{
          __html: `{var n=document.getElementById(${JSON.stringify(id)});if(n)n.textContent=new Intl.DateTimeFormat(undefined,${JSON.stringify(options)}).format(${at})}`,
        }}
      />
    </>
  )
}
