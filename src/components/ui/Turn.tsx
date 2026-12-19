'use client'

import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Coordinate } from './Coordinate'

const InTranscript = createContext(false)

/**
 * A kept conversation as researchers read it: an ordered list of turns, with
 * marks and notes beside the participant's words (inline below them on a
 * narrow screen). An answer sits close under its question and well below the
 * answer before, so a question and its answer read as one exchange.
 */
export function Transcript({ className, children, ...props }: HTMLAttributes<HTMLOListElement>) {
  return (
    <InTranscript.Provider value={true}>
      <ol
        aria-label="Transcript"
        className={cn(
          '[&>li+li]:mt-12 [&>li[data-speaker=interviewer]+li[data-speaker=participant]]:mt-3',
          className
        )}
        {...props}
      >
        {children}
      </ol>
    </InTranscript.Provider>
  )
}

export interface TurnProps extends HTMLAttributes<HTMLElement> {
  speaker: 'interviewer' | 'participant'
  turnIndex?: number
  /** The participant's live view never shows the coordinate. */
  showCoordinate?: boolean
  /** Marks' notes and memos for this turn: the margin on a wide screen, below the words on a narrow one. */
  notes?: ReactNode
  /** The turn a citation was just followed to: the trace draws once. */
  traced?: boolean
  /** What a screen reader hears before the turn inside a Transcript; English by default. */
  speakerLabel?: string
  /** Where in the recording the turn starts ("14:32", "1:04:32"), set under the coordinate. */
  timestamp?: string | null
  /** Makes the timestamp an action that plays the recording from this turn. */
  onSeekTimestamp?: () => void
  /** What the timestamp action says to a screen reader, such as "Play from 14:32, turn 4". */
  seekLabel?: string
  /** The recording is playing from this turn: the timestamp action is the chosen one. */
  seeking?: boolean
  children: ReactNode
}

/**
 * The timestamp as an action: mono and underlined, the line a plain coordinate
 * takes, so its bar when it is the one playing sits under its own digits. The
 * target around it is a pseudo-element, 44 px tall below 768 px, so the words
 * keep their place.
 */
const SEEK =
  'relative mt-0.5 block w-fit text-left font-mono text-coord text-action underline underline-offset-4 [font-variant-numeric:tabular-nums] hover:decoration-2 after:absolute after:inset-x-0 after:-inset-y-3.5 md:after:-inset-y-1'

/** What a screen reader hears before a speaker's words, wherever they are shown. */
export const SPEAKER = { interviewer: 'Interviewer: ', participant: 'Participant: ' } as const

/**
 * One turn, in its voice and at its volume. What the participant said is the
 * largest text on the sheet, in serif and full ink, opened by the quote in the
 * study's ink hung in the margin; the interviewer, which is
 * the model, is set small in sans and a quieter ink, like everything else the
 * software says. Inside a Transcript each turn says its speaker to a screen
 * reader; a bare Turn leaves that to the screen around it. A turn that has a
 * place in a recording says it under its coordinate: plain mono, or, when
 * the recording can be played, the action that plays from there.
 */
export function Turn({
  speaker,
  turnIndex,
  showCoordinate = false,
  notes,
  traced = false,
  speakerLabel,
  timestamp,
  onSeekTimestamp,
  seekLabel,
  seeking,
  children,
  className,
  ...props
}: TurnProps) {
  const inTranscript = useContext(InTranscript)
  const Tag = inTranscript ? 'li' : 'div'
  const showCoord = showCoordinate && turnIndex !== undefined
  const laidOut = showCoord || notes !== undefined

  return (
    <Tag
      data-speaker={speaker}
      className={cn(
        'group/turn',
        laidOut && 'lg:grid lg:grid-cols-[var(--spacing-turn)_minmax(0,var(--container-words))_2.5rem_minmax(0,1fr)]',
        className
      )}
      {...props}
    >
      {showCoord ? (
        <div className="mb-1 lg:mb-0 lg:pt-1.5">
          <Coordinate className="block">t. {turnIndex}</Coordinate>
          {timestamp ? (
            onSeekTimestamp ? (
              <button type="button" aria-label={seekLabel ?? timestamp} aria-pressed={seeking} onClick={onSeekTimestamp} className={SEEK}>
                {timestamp}
              </button>
            ) : (
              <Coordinate className="mt-0.5 block">{timestamp}</Coordinate>
            )
          ) : null}
        </div>
      ) : laidOut ? (
        <span aria-hidden="true" />
      ) : null}
      <div
        className={cn(
          speaker === 'participant'
            ? 'quote-hang font-serif text-words text-ink-900'
            : 'font-sans text-question font-medium text-ink-500',
          laidOut && 'lg:col-start-2',
          traced && 'trace-draw'
        )}
      >
        {inTranscript ? <span className="sr-only">{speakerLabel ? `${speakerLabel}: ` : SPEAKER[speaker]}</span> : null}
        {children}
      </div>
      {notes !== undefined && notes !== null ? (
        <div className="mt-4 space-y-4 lg:col-start-4 lg:mt-0 lg:pt-1.5">{notes}</div>
      ) : null}
    </Tag>
  )
}
