'use client'

import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn'
import { Button } from './Button'

export interface SectionFold {
  open: boolean
  onToggle: () => void
  /** What the section holds, in one line, while it is closed: "English and French · Gemini 4 Neon". */
  summary: ReactNode
}

export interface SectionProps {
  /** The section's id; its heading is `${id}-heading` and a link to `#${id}` lands on it. */
  id: string
  title: string
  /** Heading level: h2 for top-level sections, h3 for a section nested inside another. */
  level?: 'h2' | 'h3'
  /** Optional ref for programmatic focus onto the section's visible heading. */
  headingRef?: Ref<HTMLHeadingElement>
  /** One sentence under the title: what the section is for. */
  intro?: ReactNode
  /** Actions beside the title, such as "All interviews" or "Add a memo". */
  actions?: ReactNode
  /** The participant's page beside the section on a wide screen, after it on a narrow one. */
  aside?: ReactNode
  /** A section a person does not need on every visit: one line of what it holds, opened in place. */
  fold?: SectionFold
  children: ReactNode
  className?: string
}

/**
 * One section of a place: a region named by its heading, set apart by the space
 * above it and the weight of its title, its actions beside the title. Folded,
 * it says what it holds in one line and opens in place; nothing is behind a
 * dialog.
 */
export function Section({ id, title, level = 'h2', headingRef, intro, actions, aside, fold, children, className }: SectionProps) {
  const body = `${id}-body`
  const shown = !fold || fold.open
  const Heading = level
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className={cn('scroll-mt-6 pt-10 first:pt-0', className)}>
      <div className={aside && shown ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-12' : undefined}>
        <div className="min-w-0 space-y-4">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <Heading
                ref={headingRef}
                id={`${id}-heading`}
                tabIndex={headingRef ? -1 : undefined}
                className={cn('font-sans text-ink-900', level === 'h3' ? 'text-body font-bold' : 'text-heading')}
              >
                {title}
              </Heading>
              {actions || fold ? (
                <div className="flex flex-wrap items-baseline gap-x-3">
                  {actions}
                  {fold ? (
                    <Button
                      variant="text"
                      aria-expanded={fold.open}
                      aria-controls={body}
                      aria-label={`${fold.open ? 'Hide' : 'Show'} ${title}`}
                      onClick={fold.onToggle}
                    >
                      {fold.open ? 'Hide' : 'Show'}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {fold && !fold.open ? (
              <p className="mt-1.5 max-w-measure font-sans text-body text-ink-700">{fold.summary}</p>
            ) : intro ? (
              <p className="mt-1.5 max-w-measure font-sans text-body text-ink-500">{intro}</p>
            ) : null}
          </div>
          {shown ? (
            <div id={body} className="space-y-4">
              {children}
            </div>
          ) : null}
        </div>
        {aside && shown ? <div className="mt-6 lg:sticky lg:top-6 lg:mt-0 lg:self-start">{aside}</div> : null}
      </div>
    </section>
  )
}
