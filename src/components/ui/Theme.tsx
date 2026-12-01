'use client'

import { useLayoutEffect, useRef, useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react'
import { cn } from '@/lib/cn'
import type { Ground } from '@/lib/protocol/ground'

const KEY = 'oi-theme'
const CHANGED = 'oi-theme-changed'
const SCOPE = '[data-researcher-scope]'
type Theme = 'paper' | 'night'

function stored(): Theme {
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

/** A page takes its colour from its own study, not from studies shown on a nested page. */
export function GroundHost({ as: Tag = 'div', ...props }: ComponentPropsWithoutRef<'section'> & { as?: 'div' | 'section' }) {
  return <Tag {...props} data-ground-host="" />
}

/**
 * The researcher's pages, inside the one element Night can reach. It sits in
 * the researcher layout, never the root one, so participant pages are Paper by
 * construction, also after a client-side navigation. Its inline script applies
 * the remembered choice before the first paint. It is a ground host: in Paper
 * a page that holds a study stands on that study's colour, edge to edge.
 */
export function ResearcherScope({ children, className, theme }: { children: ReactNode; className?: string; theme?: Theme }) {
  return (
    <GroundHost data-researcher-scope="" data-theme={theme} suppressHydrationWarning className={cn('min-h-dvh bg-paper-0 text-ink-700', className)}>
      {theme === undefined ? (
        <script
          type={typeof window === 'undefined' ? 'text/javascript' : 'text/plain'}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `(function(s){try{if(s&&localStorage.getItem(${JSON.stringify(KEY)})==="night")s.setAttribute("data-theme","night")}catch(e){}})(document.currentScript&&document.currentScript.parentElement)`,
          }}
        />
      ) : null}
      {children}
    </GroundHost>
  )
}

/** Paper or Night: controlled by the caller when a theme is supplied, otherwise remembered in this browser. */
export function NightToggle({ className, theme, onToggle }: { className?: string; theme?: Theme; onToggle?: () => void }) {
  return theme === undefined
    ? <StoredNightToggle className={className} />
    : <NightButton className={className} theme={theme} onToggle={onToggle} />
}

function StoredNightToggle({ className }: { className?: string }) {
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

  return <NightButton buttonRef={ref} theme={theme} onToggle={toggle} className={className} />
}

function NightButton({ buttonRef, theme, onToggle, className }: {
  buttonRef?: Ref<HTMLButtonElement>
  theme: Theme
  onToggle?: () => void
  className?: string
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-pressed={theme === 'night'}
      onClick={onToggle}
      className={cn(
        'inline-flex min-h-11 items-center px-1 font-sans text-meta text-ink-900 transition-colors md:min-h-8',
        theme === 'night'
          ? 'font-bold underline decoration-2 underline-offset-4'
          : 'font-semibold underline decoration-1 underline-offset-4 hover:decoration-2',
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
 * The participant's page inside a researcher's screen: always Paper, held in
 * a frame of the study's colour, so what the researcher sees is what a
 * participant will see and whose page it is shows before a word is read.
 */
export function PaperFrame({ label, aside, children, className }: PaperFrameProps) {
  return (
    <section aria-label={label} data-theme="paper" data-participant="" data-surface="field" className={cn('bg-paper-0 p-1.5 text-ink-900', className)}>
      <div className="flex items-baseline justify-between gap-4 px-2.5 pb-2 pt-1.5 font-sans text-meta font-semibold">
        <span>{label}</span>
        {aside ? <span>{aside}</span> : null}
      </div>
      <div data-surface="sheet" className="bg-paper-0 px-5 py-7 text-ink-700">{children}</div>
    </section>
  )
}

export interface ParticipantPageProps {
  /** The study's colour: its stored choice, or `groundOf(studyId)`. */
  ground: Ground
  children: ReactNode
  className?: string
}

/**
 * A participant's own page: always Paper, standing on the study's colour. On
 * a phone the colour is a band at the head of a white sheet; on a wide screen
 * it is the ground on both sides of the reading column. Nothing is written on
 * the colour, so the page stays quiet: the sheet holds every word.
 */
export function ParticipantPage({ ground, children, className }: ParticipantPageProps) {
  return (
    <div data-theme="paper" data-participant="" data-ground={ground} data-surface="field" className={cn('flex min-h-dvh flex-col bg-paper-0 pt-6 sm:px-8 sm:pt-16', className)}>
      <div data-surface="sheet" className="mx-auto w-full max-w-[40rem] flex-1 bg-paper-0 px-5 py-8 text-ink-700 sm:px-10 sm:py-12">
        {children}
      </div>
    </div>
  )
}

export type SheetProps = ComponentPropsWithoutRef<'div'> & { ground?: Ground }

/**
 * A reading and writing surface inside a researcher page, keeping the white
 * sheet (or Night sheet) when the page holds a coloured study in Paper mode.
 */
export function Sheet({ children, className, ground, ...props }: SheetProps) {
  return (
    <div {...props} data-ground={ground} data-surface="sheet" className={cn('bg-paper-0 text-ink-700', className)}>
      {children}
    </div>
  )
}
