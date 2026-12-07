'use client'

import { useId, useLayoutEffect, useRef, useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react'
import { cn } from '@/lib/cn'
import type { Ground } from '@/lib/protocol/ground'
import { QuoteMark } from './Quote'
import { Verbatim } from './Verbatim'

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

const THEMES = [
  { value: 'paper', label: 'Paper' },
  { value: 'night', label: 'Night' },
] as const satisfies readonly { value: Theme; label: string }[]

/** Paper or Night: controlled by the caller when a theme is supplied, otherwise remembered in this browser. */
export function ThemeChoice({ className, theme, onChange }: { className?: string } & (
  { theme?: never; onChange?: never } | { theme: Theme; onChange: (theme: Theme) => void }
)) {
  return theme === undefined
    ? <StoredThemeChoice className={className} />
    : <ThemeSegments className={className} theme={theme} onChange={onChange} />
}

function StoredThemeChoice({ className }: { className?: string }) {
  const ref = useRef<HTMLFieldSetElement>(null)
  const theme = useSyncExternalStore(subscribe, stored, () => 'paper' as const)

  // The stored choice, not the render's: during hydration `theme` is the
  // server's Paper, and writing it would undo the inline script for a frame.
  // This also covers a scope that mounted after a client-side navigation,
  // where the inline script does not run.
  useLayoutEffect(() => {
    ref.current?.closest(SCOPE)?.setAttribute('data-theme', stored())
  }, [])

  const choose = (next: Theme) => {
    try {
      localStorage.setItem(KEY, next)
    } catch {
      // Storage refused: the choice lasts for this page only.
    }
    ref.current?.closest(SCOPE)?.setAttribute('data-theme', next)
    window.dispatchEvent(new Event(CHANGED))
  }

  return <ThemeSegments fieldRef={ref} theme={theme} onChange={choose} className={className} />
}

/** The two themes as segments, one radio group, sized for a bar. */
function ThemeSegments({ fieldRef, theme, onChange, className }: {
  fieldRef?: Ref<HTMLFieldSetElement>
  theme: Theme
  onChange: (theme: Theme) => void
  className?: string
}) {
  const name = useId()
  return (
    <fieldset ref={fieldRef} className={cn('flex gap-x-4 font-sans text-meta', className)}>
      <legend className="sr-only">Theme</legend>
      {THEMES.map((option) => (
        <label
          key={option.value}
          className="segment px-0.5 font-semibold text-ink-900 has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-action"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={theme === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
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
 * a frame of the study's colour with its quote at the head, as the
 * participant sees their page, so whose page it is shows before a word is read.
 */
export function PaperFrame({ label, aside, children, className }: PaperFrameProps) {
  return (
    <section aria-label={label} data-theme="paper" data-participant="" data-surface="field" className={cn('bg-paper-0 p-2 text-ink-900', className)}>
      <div className="flex items-start justify-between gap-4 px-3 pb-3 pt-2 font-sans text-meta font-semibold">
        <span className="flex items-start gap-3">
          <QuoteMark size="block" className="mt-0.5 text-[1.25rem]" />
          <span className="pt-0.5">{label}</span>
        </span>
        {aside ? <span className="pt-0.5">{aside}</span> : null}
      </div>
      <div data-surface="sheet" className="overflow-x-clip bg-paper-0 px-5 py-7 text-ink-700">{children}</div>
    </section>
  )
}

/** Past this many characters a study's name steps down from the cover's size to the shelf's. */
const LONG_NAME = 48

export interface ParticipantPageProps {
  /** The study's colour, from `studyGround(studyId, protocol.ground)`. */
  ground: Ground
  /** The study's name: on a wide screen it stands on the block, and the page's own heading of it is for screen readers. */
  name?: string
  /** open while the interview is open; close once the participant's words are kept. */
  quote?: 'open' | 'close'
  children: ReactNode
  className?: string
}

/**
 * A participant's own page: always Paper. The study's colour is a block with
 * its quote: a band at the head of the page on a phone; on a wide screen a
 * column the height of the page that also carries the study's name at its
 * head, the same block the researcher finds the study by on their shelf. The
 * name scrolls with the page, so however long it is, all of it can be read.
 * Every other word is on the white sheet, at the reading measure. "Wide" is the
 * page's own width (a container query), so a page shown beside another is laid
 * out for the room it has; anything inside that changes with the column uses
 * the same `@5xl:` variant.
 */
export function ParticipantPage({ ground, name, quote = 'open', children, className }: ParticipantPageProps) {
  return (
    <div data-theme="paper" data-participant="" data-ground={ground} className={cn('@container grid min-h-dvh bg-paper-0', className)}>
      <div className="@5xl:grid @5xl:grid-cols-[minmax(18rem,5fr)_minmax(0,7fr)]">
        <div data-surface="field" aria-hidden="true" className="flex h-24 flex-col justify-end gap-10 bg-paper-0 px-5 pb-5 text-ink-900 sm:h-32 sm:px-10 @5xl:h-auto @5xl:justify-start @5xl:px-12 @5xl:py-14">
          <QuoteMark side={quote} size="block" className="text-[2.5rem] sm:text-[3rem] @5xl:text-[4rem]" />
          {name ? (
            <Verbatim size={name.length > LONG_NAME ? 'shelf' : 'cover'} className="hidden max-w-[16ch] text-balance @5xl:block">
              {name}
            </Verbatim>
          ) : null}
        </div>
        <div data-surface="sheet" className="overflow-x-clip bg-paper-0 px-5 py-8 text-ink-700 sm:px-10 sm:py-12 @5xl:px-16 @5xl:py-16">
          <div className="max-w-[40rem]">{children}</div>
        </div>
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
