'use client'

import {
  useCallback,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { cn } from '@/lib/cn'
import { Button } from './Button'
import { useFocusNext } from './focus'

export interface StageProps {
  /** The stage's id; its heading is `${id}-heading` and a link to `#${id}` scrolls directly to it. */
  id: string
  /** Optional 1-based stage number rendered before the title in a numbered sequence (never progress dots). */
  step?: number
  title: string
  /** One sentence under the title while open: what this stage decides. */
  intro?: ReactNode
  open: boolean
  /** Opens a settled stage in place. Omit or pass `canEdit={false}` for a reader. */
  onOpen?: () => void
  /** Settles an open stage in place via Escape (or `closeLabel` when `showCloseButton` is set). */
  onClose?: () => void
  /** Label for `onClose` when `showCloseButton` is true; defaults to `'Done'`. */
  closeLabel?: string
  /** Defaults to `false` so open stages rely on Escape, Continue or Save without redundant Done buttons (Law 7). */
  showCloseButton?: boolean
  /** Optional quiet progression action at the foot of an open stage; caller pairs with `useFocusNext` onto the next stage's `headingRef`. */
  onContinue?: () => void
  /** Label for `onContinue`; defaults to `'Continue'`. */
  continueLabel?: string
  /** Crisp 1–2 line summary shown while settled (`!open`), quoting the researcher's words or `Facts`. */
  summary: ReactNode
  /** Marks a settled stage that holds unsaved draft edits so modified work is never hidden. */
  dirty?: boolean
  /** Quiet meta label shown on a settled stage when `dirty`; defaults to `'Changed'`. */
  dirtyLabel?: string
  /** Label for the settled stage's open action; defaults to `'Change'`. */
  changeLabel?: string
  /** Defaults to `true`. When `false`, edit and progression controls are absent (Law 6). */
  canEdit?: boolean
  /** Ref attached to the stage's `<h2 tabIndex={-1}>` for synchronous `useFocusNext` handoff. */
  headingRef?: Ref<HTMLHeadingElement>
  /** Optional stage-level actions beside the title. */
  actions?: ReactNode
  /** Optional live companion or `PaperFrame` preview beside the stage while `open`. */
  aside?: ReactNode
  children: ReactNode
  className?: string
}

function namedAction(verb: string, title: string): string {
  return verb.toLowerCase().includes(title.toLowerCase()) ? verb : `${verb} ${title}`
}

/**
 * One progressive stage on a protocol sheet: open while being composed or
 * revised, settled into a quiet summary of the researcher's own choices when
 * closed. Set apart by space and type alone — no boxes, no dividing rules, no
 * progress dots — with synchronous focus handoff between settled and open
 * states and across `Escape`, `Continue` or `#hash` jumps.
 */
export function Stage({
  id,
  step,
  title,
  intro,
  open,
  onOpen,
  onClose,
  closeLabel = 'Done',
  showCloseButton = false,
  onContinue,
  continueLabel = 'Continue',
  summary,
  dirty = false,
  dirtyLabel = 'Changed',
  changeLabel = 'Change',
  canEdit = true,
  headingRef,
  actions,
  aside,
  children,
  className,
}: StageProps) {
  const headingId = `${id}-heading`
  const bodyId = `${id}-body`
  const ownHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const changeRef = useRef<HTMLButtonElement | null>(null)

  const setHeadingRef = useCallback(
    (node: HTMLHeadingElement | null) => {
      ownHeadingRef.current = node
      if (typeof headingRef === 'function') {
        return headingRef(node)
      }
      if (headingRef) {
        headingRef.current = node
      }
    },
    [headingRef]
  )

  const focusNext = useFocusNext<'heading' | 'change'>((to) => {
    if (to === 'heading') return open ? ownHeadingRef.current : null
    return !open ? changeRef.current : null
  })

  const heading = (
    <h2
      ref={setHeadingRef}
      id={headingId}
      tabIndex={-1}
      className="font-sans text-heading text-ink-900"
    >
      {step !== undefined ? (
        <>
          <span className={cn('mr-1.5 tabular-nums', open ? 'text-ink-900' : 'text-ink-500')}>
            {step}.
          </span>
          {' '}
        </>
      ) : null}
      {title}
    </h2>
  )

  const interactive = canEdit && Boolean(onOpen)

  if (!open) {
    const handleOpen = () => {
      if (!interactive || !onOpen) return
      focusNext('heading')
      onOpen()
    }

    const handleSettledClick = (event: MouseEvent<HTMLDivElement>) => {
      if (!interactive) return
      const target = event.target as Element | null
      if (target?.closest('a, button, input, select, textarea, summary, [role="button"]')) return
      if (typeof window !== 'undefined' && window.getSelection()?.toString()) return
      handleOpen()
    }

    return (
      <section
        id={id}
        aria-labelledby={headingId}
        data-stage="settled"
        className={cn('scroll-mt-6 pt-10 first:pt-0', className)}
      >
        <div
          onClick={interactive ? handleSettledClick : undefined}
          className={cn(
            'max-w-[44rem]',
            interactive && '-mx-3 cursor-pointer px-3 py-2.5 transition-colors hover:bg-paper-2'
          )}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            {heading}
            {dirty || actions || interactive ? (
              <div className="flex flex-wrap items-baseline gap-x-4">
                {dirty ? (
                  <span className="font-sans text-meta font-semibold text-ink-500">
                    {dirtyLabel}
                  </span>
                ) : null}
                {actions}
                {interactive ? (
                  <Button
                    ref={changeRef}
                    type="button"
                    variant="text"
                    data-stage-trigger="open"
                    aria-expanded={false}
                    aria-label={namedAction(changeLabel, title)}
                    onClick={handleOpen}
                  >
                    {changeLabel}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="mt-1.5 max-w-measure font-sans text-body text-ink-700">
            {summary}
          </div>
        </div>
      </section>
    )
  }

  const canClose = canEdit && Boolean(onClose)
  const showClose = canClose && showCloseButton
  const showContinue = canEdit && Boolean(onContinue)

  const handleClose = () => {
    if (!canClose || !onClose) return
    if (interactive) {
      focusNext('change')
    }
    onClose()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!canClose || event.key !== 'Escape' || event.defaultPrevented) return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.nativeEvent.isComposing) return
    event.stopPropagation()
    handleClose()
  }

  return (
    <section
      id={id}
      aria-labelledby={headingId}
      data-stage="open"
      onKeyDown={canClose ? handleKeyDown : undefined}
      className={cn('scroll-mt-6 pt-10 first:pt-0', className)}
    >
      <div
        className={
          aside
            ? 'lg:grid lg:grid-cols-[minmax(0,44rem)_minmax(18rem,1fr)] lg:items-start lg:gap-12'
            : 'max-w-[44rem]'
        }
      >
        <div className="min-w-0 space-y-5">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              {heading}
              {actions || showClose ? (
                <div className="flex flex-wrap items-baseline gap-x-4">
                  {actions}
                  {showClose ? (
                    <Button
                      type="button"
                      variant="text"
                      aria-expanded={true}
                      aria-controls={bodyId}
                      aria-label={namedAction(closeLabel, title)}
                      onClick={handleClose}
                    >
                      {closeLabel}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
            {intro ? (
              <p className="mt-1.5 max-w-measure font-sans text-body text-ink-500">
                {intro}
              </p>
            ) : null}
          </div>
          <div id={bodyId} className="space-y-5 motion-safe:animate-settle">
            {children}
            {showContinue ? (
              <div className="pt-2">
                <Button type="button" variant="quiet" onClick={onContinue}>
                  {continueLabel}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
        {aside ? (
          <div className="mt-8 min-w-0 lg:sticky lg:top-14 lg:mt-0 motion-safe:animate-settle">
            {aside}
          </div>
        ) : null}
      </div>
    </section>
  )
}
