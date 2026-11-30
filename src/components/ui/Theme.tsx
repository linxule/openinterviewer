'use client'

import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

const KEY = 'oi-theme'
const CHANGED = 'oi-theme-changed'
const SCOPE = '[data-researcher-scope]'

function stored(): 'night' | 'paper' {
  try {
    return localStorage.getItem(KEY) === 'night' ? 'night' : 'paper'
  } catch {
    return 'paper'
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGED, onChange)
    window.removeEventListener('storage', onChange)
  }
}

/**
 * The researcher's pages, inside the one element Night can reach. It sits in
 * the researcher layout, never the root one, so participant pages are Paper by
 * construction, also after a client-side navigation. Its inline script applies
 * the remembered choice before the first paint.
 */
export function ResearcherScope({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-researcher-scope="" suppressHydrationWarning className={cn('min-h-dvh bg-paper-0 text-ink-700', className)}>
      <script
        type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{
          __html: `(function(s){try{if(s&&localStorage.getItem(${JSON.stringify(KEY)})==="night")s.setAttribute("data-theme","night")}catch(e){}})(document.currentScript&&document.currentScript.parentElement)`,
        }}
      />
      {children}
    </div>
  )
}

/** Paper or Night for this browser. A pressed button, inside a ResearcherScope. */
export function NightToggle({ className }: { className?: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  const theme = useSyncExternalStore(subscribe, stored, () => 'paper' as const)

  // The stored choice, not the render's: during hydration `theme` is the
  // server's Paper, and writing it would undo the inline script for a frame.
  // This also covers a scope that mounted after a client-side navigation,
  // where the inline script does not run.
  useLayoutEffect(() => {
    ref.current?.closest(SCOPE)?.setAttribute('data-theme', stored())
  }, [])

  const toggle = () => {
    const next = theme === 'night' ? 'paper' : 'night'
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // Storage refused: the choice lasts for this page only.
    }
    ref.current?.closest(SCOPE)?.setAttribute('data-theme', next)
    window.dispatchEvent(new Event(CHANGED))
  }

  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={theme === 'night'}
      onClick={toggle}
      className={cn(
        'min-h-11 font-sans text-meta underline-offset-4 hover:underline md:min-h-8',
        theme === 'night' ? 'font-semibold text-ink-900' : 'text-ink-500',
        className
      )}
    >
      Night
    </button>
  )
}

export interface PaperFrameProps {
  /** What the frame shows, above it: "What a participant reads". Names the region. */
  label: string
  /** Facts beside the label, such as the language shown. */
  aside?: ReactNode
  children: ReactNode
  className?: string
}

/**
 * The participant's page inside a researcher's screen: always Paper, framed by
 * a hairline, so what the researcher sees is what a participant will see.
 */
export function PaperFrame({ label, aside, children, className }: PaperFrameProps) {
  return (
    <section aria-label={label} data-theme="paper" className={cn('border border-ink-300 bg-paper-0 text-ink-700', className)}>
      <div className="flex items-baseline justify-between gap-4 border-b border-ink-300 px-4 py-2 font-sans text-meta text-ink-500">
        <span>{label}</span>
        {aside ? <span>{aside}</span> : null}
      </div>
      <div className="px-5 py-6">{children}</div>
    </section>
  )
}
