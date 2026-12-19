'use client'

import Link from 'next/link'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ProjectRole } from '@/lib/people/types'
import { cn } from '@/lib/cn'
import { CONTROL } from './Field'
import { Button } from './Button'
import { RowName } from './ConfirmInPlace'
import { Ground } from './Ground'
import type { Ground as GroundName } from '@/lib/protocol/ground'
import { MarkedName } from './Mark'
import { Time } from './Time'
import { QuoteMark } from './Quote'
import { Verbatim } from './Verbatim'
import type { Destination } from './Segment'
import type { Turn } from '@/lib/conversation/types'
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
      <span className="font-bold text-ink-900">Version {version}</span>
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-3 font-sans sm:grid-cols-[minmax(0,19rem)_6.5rem_auto] sm:justify-start sm:gap-x-8">
      <span className="min-w-0">
        <span className="block truncate text-body font-bold text-ink-900">{name ?? email}</span>
        {name ? <span className="block truncate text-meta text-ink-500">{email}</span> : null}
      </span>
      <span className="text-meta text-ink-700">{ROLE_WORDS[role]}</span>
      {controls ? <span className="col-span-2 flex flex-wrap gap-x-4 sm:col-span-1 sm:-my-3 sm:justify-start sm:has-[[role=group]]:my-0 has-[[role=group]]:col-span-full has-[[role=group]]:col-start-1 has-[[role=group]]:row-start-auto has-[[role=group]]:justify-start"><RowName.Provider value={name ?? email}>{controls}</RowName.Provider></span> : null}
    </li>
  )
}

export interface RegisterProps {
  /** Names the list for a screen reader: "Latest interviews". */
  label: string
  children: ReactNode
  className?: string
}

/** A table of contents for a place: rows that are links, set apart by space. Full width, never the reading measure. */
export function Register({ label, children, className }: RegisterProps) {
  return (
    <ul aria-label={label} className={className}>
      {children}
    </ul>
  )
}

export type RegisterRowProps = Destination & {
  /** For a place that moves focus to this row. */
  id?: string
  title: ReactNode
  /** Short facts, joined with " · ". */
  facts?: readonly ReactNode[]
  /**
   * The people who have marked passages in what the row leads to, when the
   * place knows it. Their names carry the study's marker, so a register shows
   * how far a study has been read and by whom. Omit it and the row is as before.
   */
  markedBy?: readonly string[]
  /** Under the row, outside its link: the places inside what it leads to, such as `SaidRow`s in a list. */
  children?: ReactNode
}

/**
 * One row, one link (or one button, for a row that opens in place): its
 * title, underlined, who has marked it, then its facts. Everything else is
 * inside it, and only the title carries the underline.
 */
export function RegisterRow({ href, onSelect, id, title, facts = [], markedBy = [], children }: RegisterRowProps) {
  const className = 'group -mx-3 flex w-[calc(100%+1.5rem)] flex-col items-start gap-0.5 px-3 py-3 text-left font-sans outline-offset-[-3px] hover:bg-paper-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6'
  const face = (
    <>
      <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span className="text-body font-bold text-ink-900 underline decoration-1 underline-offset-4 group-hover:decoration-2">{title}</span>
        {markedBy.length > 0 ? (
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-meta">
            <span className="sr-only">Marked by </span>
            {markedBy.map((name, index) => (
              <span key={name}>
                <MarkedName>{name}</MarkedName>
                {index < markedBy.length - 1 ? <span className="sr-only">, </span> : null}
              </span>
            ))}
          </span>
        ) : null}
      </span>
      <Facts items={facts} />
    </>
  )
  return (
    <li>
      {href !== undefined
        ? <Link id={id} href={href} className={className}>{face}</Link>
        : <button id={id} type="button" onClick={onSelect} className={className}>{face}</button>}
      {children}
    </li>
  )
}

export interface SaidRowProps {
  /** The turn's address: `<interview>#turn-4`. */
  href: string
  /** The turn's coordinate, "t. 4". */
  turn: string
  speaker: Turn['role']
  /** The words found, cut where the line would run on. */
  children: ReactNode
}

/**
 * Where words were found in a transcript, as a link to that turn: its
 * coordinate underlined, then the words. A participant's keep their voice,
 * with the study's quote hung before them; an interviewer's are the
 * interface's.
 */
export function SaidRow({ href, turn, speaker, children }: SaidRowProps) {
  return (
    <li>
      <Link href={href} className="group -mx-3 grid grid-cols-[3rem_minmax(0,1fr)] items-baseline gap-x-3 px-3 py-1.5 outline-offset-[-3px] hover:bg-paper-2">
        <span className="font-mono text-[12px] text-ink-900 underline decoration-1 underline-offset-4 [font-variant-numeric:tabular-nums] group-hover:decoration-2">{turn}</span>
        {speaker === 'participant'
          ? <Verbatim as="span" size="prose" hang className="max-w-measure text-ink-700">{children}</Verbatim>
          : <span className="max-w-measure font-sans text-body text-ink-500">{children}</span>}
      </Link>
    </li>
  )
}

export type StudyRowProps = Destination & {
  /** The study's name, in the researcher's words. */
  name: string
  /** The study's colour, from `studyGround(studyId, protocol.ground)`. */
  ground: GroundName
  /** Short facts, joined with " · ": "Taking participants", "41 interviews". */
  facts?: readonly ReactNode[]
}

/**
 * The studies of a project, as blocks of their colours: one column on a
 * phone, two from 768 px, set close so the colours read as one shelf.
 */
export function Shelf({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <ul aria-label={label} className={cn('grid gap-1.5 md:grid-cols-2', className)}>
      {children}
    </ul>
  )
}

/**
 * One study on a shelf: a block of its colour, its quote at the head in the
 * colour's own deep tone, its name in the researcher's serif at the foot, and
 * its facts under the name. One block, one link (or one button).
 */
export function StudyRow({ href, onSelect, name, ground, facts = [] }: StudyRowProps) {
  const className = 'group flex min-h-56 w-full flex-col justify-between gap-8 p-5 text-left font-sans outline-offset-[-3px] sm:min-h-64 sm:p-7'
  const face = (
    <>
      <QuoteMark size="block" className="text-[2.75rem] sm:text-[3.5rem]" />
      <span className="flex flex-col gap-3">
        <Verbatim as="span" size="shelf" className="max-w-[18ch] text-balance text-study-name group-hover:underline group-hover:decoration-2 group-hover:underline-offset-[0.16em]">
          {name}
        </Verbatim>
        <Facts items={facts} className="font-semibold" />
      </span>
    </>
  )
  // A study that opens in place (the demo's chooser) is a button; one that is somewhere else is a link.
  return (
    <Ground as="li" ground={ground} className="flex">
      {href !== undefined
        ? <Link href={href} className={className}>{face}</Link>
        : <button type="button" onClick={onSelect} className={className}>{face}</button>}
    </Ground>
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
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-3 font-sans sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
      <span className="text-body font-bold text-ink-900">{name}</span>
      <Facts items={facts} className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto" />
      {controls ? <span className="col-start-2 row-start-1 -my-3 flex justify-end gap-x-3 sm:col-start-3 has-[[role=group]]:my-0 has-[[role=group]]:col-span-full has-[[role=group]]:col-start-1 has-[[role=group]]:row-start-auto has-[[role=group]]:justify-start"><RowName.Provider value={name}>{controls}</RowName.Provider></span> : null}
    </li>
  )
}

export interface LinkMadeProps {
  name: string
  /** The address, shown this once. */
  url: string
  /** Names the group for screen readers (`aria-label`) instead of using the prompt sentence as `aria-labelledby`. */
  label?: string
  /** The sentence above the address field. Defaults to the participant-link warning. */
  prompt?: string
  /** The copy button's label. Defaults to "Copy link". */
  copyLabel?: string
  /** Puts it away ("Done"); the place then moves focus, usually to "Make a link". */
  onDismiss?: () => void
}

const DEFAULT_LINK_PROMPT = 'Copy this participant link now; its address won’t be shown again.'

/**
 * The moment a link is made, said in place where it was asked for: the
 * address in a read-only field, Copy, and "Copied." announced. It is never a
 * Notice, so it never competes with the screen's one notice. It takes focus
 * when it appears.
 */
export function LinkMade({
  name,
  url,
  label,
  prompt = DEFAULT_LINK_PROMPT,
  copyLabel = 'Copy link',
  onDismiss,
}: LinkMadeProps) {
  const id = useId()
  const sentenceId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  useLayoutEffect(() => {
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
      aria-label={label}
      aria-labelledby={label ? undefined : sentenceId}
      aria-describedby={label ? sentenceId : undefined}
      tabIndex={-1}
      className="max-w-measure border-l-[6px] border-ink-900 py-1 pl-4 font-sans motion-safe:animate-settle"
    >
      <p id={sentenceId} className="text-body font-semibold text-ink-900">
        {prompt}
      </p>
      <label htmlFor={id} className="sr-only">
        Address of {name}
      </label>
      <input
        id={id}
        readOnly
        value={url}
        onFocus={(event) => event.currentTarget.select()}
        className={cn(CONTROL, 'mt-3 w-full font-mono text-coord')}
      />
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button variant="primary" type="button" onClick={copy}>
          {copyLabel}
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
