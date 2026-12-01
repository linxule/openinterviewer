'use client'

import Link from 'next/link'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ProjectRole } from '@/lib/people/types'
import { cn } from '@/lib/cn'
import { studyGround, type Ground } from '@/lib/protocol/ground'
import { Verbatim } from './Verbatim'
import { PLACES, STUDY_STATE_WORDS, type Place } from './words'

export interface PageHeadingProps {
  /** The page's one h1: "Studies", "Interview 12". It takes focus when it arrives or changes. */
  title: string
  /** The page's own actions, beside its title; they wrap below it on a narrow screen. */
  actions?: ReactNode
  /** page: top-level places (Studies, Project, Installation). place: stepped down inside StudyFrame under the study's serif name. */
  level?: 'page' | 'place'
}

/**
 * A page's title row: its one h1, focused when the page arrives so a screen
 * reader hears where it is, and the page's actions beside it. StudyFrame uses
 * it with level="place" so the study's serif name stays the top of the
 * hierarchy; pages outside a study use it at level="page".
 */
export function PageHeading({ title, actions, level = 'page' }: PageHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [title])
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 font-sans">
      <h1 ref={ref} tabIndex={-1} className={cn('text-ink-900', level === 'place' ? 'text-place-heading' : 'text-title')}>
        {title}
      </h1>
      {actions ? <div className="flex flex-wrap items-center gap-x-5 gap-y-2">{actions}</div> : null}
    </div>
  )
}

type StudyProject = { name: string; href?: string; onSelect?: () => void }

// Route-backed places also use the frame's project address for their own links.
export interface StudyFrameProps<Project extends StudyProject = StudyProject & { href: string }> {
  studyId: string
  studyName: string
  project: Project
  place: Place
  /** Show the places as buttons when changing places does not change the route. */
  onSelectPlace?: (place: Place) => void
  /** The place's heading, which takes focus when the place opens: "Overview", "Interview 12". */
  heading: string
  /** The person's role in the study's project. A reader is told once, here. */
  role: ProjectRole
  /** Where the study stands, in words: "Taking participants", "Paused". */
  state?: ReactNode
  /** The place's own actions, beside its heading. */
  actions?: ReactNode
  /** A new study not stored yet: the Protocol is its only place, and the frame says "Not saved yet". */
  unsaved?: boolean
  /** The study's colour, when the study holds one. Without it the study gets `studyGround(studyId)`. */
  ground?: Ground
  children: ReactNode
}

/**
 * The frame of a study's five places. The study stands on its own colour: the
 * project, the study's name (the researcher's words, so in serif), where it
 * stands, and the places as links (they wrap at 375 pixels; a study not saved
 * yet has only the Protocol), all on the field. On the Overview, the study's
 * front, the name is a cover and the largest thing on the screen; on the
 * places where people read and write it steps down to a running head, so that
 * nothing there is louder than the work. The place itself is written on a
 * white sheet below, which begins at a hard edge under a bar of the study's
 * colour. The bar stays at the top of the window while the sheet scrolls, and
 * once the head has gone it carries the study's name and the place, so a
 * phone and Night still say which study this is. In Paper the page round
 * the sheet is the field too. The browser title is
 * `placeTitle(heading, studyName)`, set by the shell (`components/shell/Study.tsx`).
 */
export function StudyFrame({
  studyId,
  studyName,
  project,
  place,
  onSelectPlace,
  heading,
  role,
  state,
  actions,
  unsaved = false,
  ground,
  children,
}: StudyFrameProps<StudyProject>) {
  const head = useRef<HTMLElement>(null)
  const [away, setAway] = useState(false)
  useEffect(() => {
    const element = head.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const places = unsaved ? PLACES.filter((item) => item.id === 'protocol') : PLACES
  const standing = unsaved ? (state ?? STUDY_STATE_WORDS.unsaved) : state
  const cover = place === 'overview' || unsaved
  const projectAction = 'inline-flex min-h-11 items-center text-meta font-semibold text-action md:min-h-8'
  const stands = standing || role === 'read' ? (
    <p className={cn('text-meta font-semibold', cover ? 'mt-4' : 'pb-1')}>
      {standing}
      {standing && role === 'read' ? ' · ' : null}
      {role === 'read' ? 'You can read this project' : null}
    </p>
  ) : null
  return (
    <div data-study="" data-ground={studyGround(studyId, ground)} className="font-sans">
      <header ref={head} data-surface="field" className={cn('bleed bg-paper-0 pt-2 text-ink-900', cover ? 'pb-5 sm:pb-7' : 'pb-4')}>
        {project.href !== undefined ? (
          <Link href={project.href} className={projectAction}>{project.name}</Link>
        ) : project.onSelect ? (
          <button type="button" onClick={project.onSelect} className={projectAction}>{project.name}</button>
        ) : (
          <span className="inline-flex min-h-11 items-center text-meta font-semibold text-ink-900 md:min-h-8">{project.name}</span>
        )}
        {cover ? (
          <>
            <Verbatim as="p" size="cover" className="mt-1 max-w-[18ch] text-balance text-study-name">
              {studyName}
            </Verbatim>
            {stands}
          </>
        ) : (
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-1">
            <Verbatim as="p" size="running" className="max-w-[28ch] text-balance text-study-name">
              {studyName}
            </Verbatim>
            {stands}
          </div>
        )}
        <nav aria-label="Study" className={cover ? 'mt-6 sm:mt-8' : 'mt-3'}>
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {places.map((item) => {
              const current = item.id === place
              const itemProps = {
                'aria-current': current ? 'page' as const : undefined,
                className: cn(
                  'flex min-h-11 items-center border-b-[3px] pb-1 text-place transition-colors md:min-h-10',
                  current
                    ? 'border-study-name font-bold text-study-name'
                    : 'border-transparent font-medium text-ink-900 hover:border-current'
                ),
              }
              return (
                <li key={item.id}>
                  {onSelectPlace ? (
                    <button type="button" onClick={() => onSelectPlace(item.id)} {...itemProps}>{item.label}</button>
                  ) : (
                    <Link href={`/studies/${studyId}${item.segment}`} {...itemProps}>{item.label}</Link>
                  )}
                </li>
              )
            })}
          </ul>
        </nav>
      </header>
      <div data-surface="field" data-study-bar="" aria-hidden="true" className={cn('sticky top-0 z-20 h-1 bg-study', !away && 'bleed-study')}>
        {away ? (
          <p className="bleed-study absolute inset-x-0 top-0 flex min-h-9 items-center gap-x-3 overflow-hidden bg-study font-sans text-meta text-on-study">
            <Verbatim as="span" className="truncate font-extrabold">
              {studyName}
            </Verbatim>
            <span className="shrink-0 font-semibold">{PLACES.find((item) => item.id === place)?.label}</span>
          </p>
        ) : null}
      </div>
      <div data-surface="sheet" className="-mx-4 bg-paper-0 px-4 pb-16 pt-8 text-ink-700 has-[[data-action-bar]]:pb-0 sm:-mx-8 sm:px-8 sm:pt-10 lg:-mx-12 lg:px-12">
        <PageHeading title={heading} actions={actions} level="place" />
        <div className="mt-8">{children}</div>
      </div>
    </div>
  )
}
