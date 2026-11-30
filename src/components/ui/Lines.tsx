'use client'

import Link from 'next/link'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ProjectRole } from '@/lib/people/types'
import { cn } from '@/lib/cn'
import { Button } from './Button'
import { RowName } from './ConfirmInPlace'
import { Time } from './Time'
import { ROLE_WORDS } from './words'

export interface FactsProps {
  /** Short facts in reading order; empty ones are skipped. */
  items: readonly ReactNode[]
  className?: string
}

/** "Dec 2, 2026 · 34 minutes · English": facts joined by a middle dot, in meta type. */
export function Facts({ items, className }: FactsProps) {
  const present = items.filter((item) => item !== null && item !== undefined && item !== false && item !== '')
  if (present.length === 0) return null
  return (
    <span className={cn('font-sans text-meta text-ink-500', className)}>
      {present.map((item, index) => (
        <span key={index}>
          {index > 0 ? ' · ' : null}
          {item}
        </span>
      ))}
    </span>
  )
}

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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 border-b border-ink-200 py-3 font-sans sm:grid-cols-[minmax(0,18rem)_7rem_minmax(0,1fr)]">
      <span className="min-w-0">
        <span className="block truncate text-body font-medium text-ink-900">{name ?? email}</span>
        {name ? <span className="block truncate text-meta text-ink-500">{email}</span> : null}
      </span>
      <span className="text-meta text-ink-700">{ROLE_WORDS[role]}</span>
      {controls ? <span className="col-span-2 flex flex-wrap gap-x-3 sm:col-span-1 sm:-my-3 sm:justify-end sm:has-[[role=group]]:my-0 has-[[role=group]]:col-span-full has-[[role=group]]:col-start-1 has-[[role=group]]:row-start-auto has-[[role=group]]:justify-start"><RowName.Provider value={name ?? email}>{controls}</RowName.Provider></span> : null}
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
        className="group flex flex-col gap-0.5 py-3 font-sans outline-offset-[-2px] hover:bg-paper-1 sm:-mx-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6 sm:px-2"
      >
        <span className="text-body font-medium text-ink-900 group-hover:text-action">{title}</span>
        <Facts items={facts} />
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

export interface LinkLineProps {
  /** The name the researcher gave the link: "Panel A". */
  name: string
  /** "Made 20 Nov", "expires 1 Jan" or "no expiry", "31 interviews". */
  facts: readonly ReactNode[]
  /** Revoke, for a person who can edit: a ConfirmInPlace with a text trigger, which takes the row's width when open. Absent for a reader. */
  controls?: ReactNode
}

/** One participant link, by its name. Its address is never shown again after it was made. A list item. */
export function LinkLine({ name, facts, controls }: LinkLineProps) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 border-b border-ink-200 py-3 font-sans sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
      <span className="text-body font-medium text-ink-900">{name}</span>
      <Facts items={facts} className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto" />
      {controls ? <span className="col-start-2 row-start-1 -my-3 flex justify-end gap-x-3 sm:col-start-3 has-[[role=group]]:my-0 has-[[role=group]]:col-span-full has-[[role=group]]:col-start-1 has-[[role=group]]:row-start-auto has-[[role=group]]:justify-start"><RowName.Provider value={name}>{controls}</RowName.Provider></span> : null}
    </li>
  )
}

export interface LinkMadeProps {
  name: string
  /** The address, shown this once. */
  url: string
  /** Puts it away ("Done"); the place then moves focus, usually to "Make a link". */
  onDismiss?: () => void
}

/**
 * The moment a participant link is made, said in place where it was asked
 * for: the address in a read-only field, Copy, and "Copied." announced. It is
 * never a Notice, so it never competes with the screen's one notice. It takes
 * focus when it appears.
 */
export function LinkMade({ name, url, onDismiss }: LinkMadeProps) {
  const id = useId()
  const sentenceId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  useEffect(() => {
    ref.current?.focus()
  }, [])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setStatus('Copied.')
    } catch {
      setStatus('This browser would not copy. Select the address and copy it.')
    }
  }
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={sentenceId}
      tabIndex={-1}
      className="max-w-measure border-l-2 border-ink-900 py-1 pl-4 font-sans outline-none focus-visible:outline-2 motion-safe:animate-settle"
    >
      <p id={sentenceId} className="text-body font-medium text-ink-900">
        Copy this participant link now; its address won’t be shown again.
      </p>
      <label htmlFor={id} className="sr-only">
        Address of {name}
      </label>
      <input
        id={id}
        readOnly
        value={url}
        onFocus={(event) => event.currentTarget.select()}
        className="mt-3 w-full rounded-sm border border-ink-400 bg-paper-1 px-3 py-2 font-mono text-coord text-ink-900"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" type="button" onClick={copy}>
          Copy link
        </Button>
        {onDismiss ? (
          <Button type="button" onClick={onDismiss}>
            Done
          </Button>
        ) : null}
        <span role="status" className="text-meta text-ink-500">
          {status}
        </span>
      </div>
    </div>
  )
}
