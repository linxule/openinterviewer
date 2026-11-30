'use client'

import Link from 'next/link'
import { useEffect, useRef, type ReactNode } from 'react'
import type { ProjectRole } from '@/lib/people/types'
import { cn } from '@/lib/cn'
import { PLACES, STUDY_STATE_WORDS, type Place } from './words'

export interface PageHeadingProps {
  /** The page's one h1: "Studies", "Interview 12". It takes focus when it arrives or changes. */
  title: string
  /** The page's own actions, beside its title; they wrap below it on a narrow screen. */
  actions?: ReactNode
}

/**
 * A page's title row: its one h1, focused when the page arrives so a screen
 * reader hears where it is, and the page's actions beside it. StudyFrame uses
 * it for every place; pages outside a study (Studies, a project, Installation)
 * use it directly.
 */
export function PageHeading({ title, actions }: PageHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [title])
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-3 font-sans">
      <h1 ref={ref} tabIndex={-1} className="text-title text-ink-900 outline-none focus-visible:outline-2">
        {title}
      </h1>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export interface StudyFrameProps {
  studyId: string
  studyName: string
  project: { name: string; href: string }
  place: Place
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
  children: ReactNode
}

/**
 * The frame of a study's five places, like a running head over a document:
 * the project, the study, the places as links (they wrap at 375 pixels; a
 * study not saved yet has only the Protocol), then
 * the place's PageHeading. The browser title is
 * `placeTitle(heading, studyName)`, set by the place's page file.
 */
export function StudyFrame({
  studyId,
  studyName,
  project,
  place,
  heading,
  role,
  state,
  actions,
  unsaved = false,
  children,
}: StudyFrameProps) {
  const places = unsaved ? PLACES.filter((item) => item.id === 'protocol') : PLACES
  const standing = unsaved ? (state ?? STUDY_STATE_WORDS.unsaved) : state
  return (
    <div className="font-sans">
      <header>
        <Link href={project.href} className="text-meta text-action underline-offset-4 hover:underline">
          {project.name}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="text-heading text-ink-900">{studyName}</p>
          {standing || role === 'read' ? (
            <p className="text-meta text-ink-500">
              {standing}
              {standing && role === 'read' ? ' · ' : null}
              {role === 'read' ? 'You can read this project' : null}
            </p>
          ) : null}
        </div>
        <nav aria-label="Study" className="mt-2">
          <ul className="flex flex-wrap gap-x-6">
            {places.map((item) => {
              const current = item.id === place
              return (
                <li key={item.id}>
                  <Link
                    href={`/studies/${studyId}${item.segment}`}
                    aria-current={current ? 'page' : undefined}
                    className={cn(
                      'flex min-h-11 items-center border-b-2 text-body md:min-h-10',
                      current
                        ? 'border-action font-semibold text-ink-900'
                        : 'border-transparent text-ink-500 hover:text-ink-900'
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
      </header>
      <div className="border-t border-ink-300 pt-7">
        <PageHeading title={heading} actions={actions} />
        <div className="mt-7">{children}</div>
      </div>
    </div>
  )
}
