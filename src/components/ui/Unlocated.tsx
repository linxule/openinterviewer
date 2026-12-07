import { cn } from '@/lib/cn'

const WHY = {
  'not-found': 'Not found in the transcript',
  deleted: 'Its interview has been deleted',
} as const

/** Why the transcript cannot show the words: they are not in it, or the interview is gone. */
export type UnlocatedWhy = keyof typeof WHY

/**
 * What a quotation the transcript does not show says: that it was not found
 * (in which interview, when known) or that its interview was deleted, then the claimed words in typed marks, in
 * sans. It is a claim, not someone's words, so it never takes the serif or
 * the hung quote. A mark's note draws these lines inside its own edge.
 */
export function UnlocatedLines({ quote, where, why = 'not-found' }: { quote: string; where?: string; why?: UnlocatedWhy }) {
  return (
    <>
      <p className="text-meta text-ink-500">{where ? `${where} · ${WHY[why]}` : WHY[why]}</p>
      <p className="mt-1 text-body text-ink-700">{`“${quote}”`}</p>
    </>
  )
}

/**
 * A quotation the model claims but the transcript does not contain, on its
 * own: open, beside a dashed line, like every suggestion nobody stands behind.
 */
export function UnlocatedQuote({ quote, where, why, className }: { quote: string; where?: string; why?: UnlocatedWhy; className?: string }) {
  return (
    <div className={cn('border-l-2 border-dashed border-ink-900 pl-3 font-sans', className)}>
      <UnlocatedLines quote={quote} where={where} why={why} />
    </div>
  )
}
