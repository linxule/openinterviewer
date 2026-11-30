import Link from 'next/link'
import type { ReactNode } from 'react'
import type { ProjectRole } from '@/lib/people/types'
import { cn } from '@/lib/cn'
import { Time } from './Time'
import { ROLE_WORDS } from './words'

export interface VersionLineProps {
  version: number
  /** The author's name, or the upgrade that wrote a 5.4 study out as version 1. */
  by: string | 'upgrade'
  at: number
  /** More facts, such as "3 in progress on version 4". */
  children?: ReactNode
}

/** "Version 5 · saved by Ana Silva, 2 Dec 2026 · 3 in progress on version 4". */
export function VersionLine({ version, by, at, children }: VersionLineProps) {
  return (
    <p className="font-sans text-meta text-ink-500">
      <span className="font-medium text-ink-900">Version {version}</span>
      {' · '}
      {by === 'upgrade' ? 'written by the upgrade to 6.0' : `saved by ${by}`}, <Time at={at} format="datetime" />
      {children ? <> · {children}</> : null}
    </p>
  )
}

export interface PersonLineProps {
  /** Null until they choose a name at first sign-in; the address stands in. */
  name: string | null
  email: string
  role: ProjectRole
  /** The owner's controls for this person. Absent for everyone else. */
  controls?: ReactNode
}

/** One member of a project: name, address, and what their role lets them do. A list item. */
export function PersonLine({ name, email, role, controls }: PersonLineProps) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 border-b border-ink-200 py-3 font-sans sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
      <span className="min-w-0">
        <span className="block truncate text-body font-medium text-ink-900">{name ?? email}</span>
        {name ? <span className="block truncate text-meta text-ink-500">{email}</span> : null}
      </span>
      <span className="text-meta text-ink-700">{ROLE_WORDS[role]}</span>
      {controls ? <span className="col-span-2 flex flex-wrap gap-x-3 sm:col-span-1 sm:justify-end">{controls}</span> : null}
    </li>
  )
}

export interface RegisterProps {
  /** Names the list for a screen reader: "Latest interviews". */
  label: string
  children: ReactNode
  className?: string
}

/** A table of contents for a place: rows that are links. Full width, never the reading measure. */
export function Register({ label, children, className }: RegisterProps) {
  return (
    <ul aria-label={label} className={cn('border-t border-ink-300', className)}>
      {children}
    </ul>
  )
}

export interface RegisterRowProps {
  href: string
  title: ReactNode
  /** Short facts, joined with " · ". */
  facts?: readonly ReactNode[]
}

/** One row, one link: its title, then its facts. Everything else is inside it. */
export function RegisterRow({ href, title, facts = [] }: RegisterRowProps) {
  return (
    <li className="border-b border-ink-200">
      <Link
        href={href}
        className="group flex flex-col gap-0.5 py-3 font-sans outline-offset-[-2px] hover:bg-paper-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6 sm:px-2"
      >
        <span className="text-body font-medium text-ink-900 group-hover:text-action">{title}</span>
        {facts.length > 0 ? (
          <span className="text-meta text-ink-500">
            {facts.map((fact, index) => (
              <span key={index}>
                {index > 0 ? ' · ' : null}
                {fact}
              </span>
            ))}
          </span>
        ) : null}
      </Link>
    </li>
  )
}

export interface EmptyProps {
  /** One sentence that says what is not there yet. */
  children: ReactNode
  /** The one thing that would fill it, when the person can do it. */
  action?: ReactNode
}

/** An empty state is a sentence and, at most, one action. No illustration. */
export function Empty({ children, action }: EmptyProps) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 py-3 font-sans text-body text-ink-500">
      <p>{children}</p>
      {action}
    </div>
  )
}
