import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { Verbatim } from './Verbatim'

type Run = { text: string; changed: boolean }

const tokens = (text: string) => text.match(/\S+\s*/g) ?? []

// Above this many word pairs the comparison would be slow; the whole text is then marked as changed.
const MAX_PAIRS = 200_000

/** The two texts as runs of shared and differing words, by the longest common sequence of words. */
export function compareWords(before: string, after: string): { before: Run[]; after: Run[] } {
  const a = tokens(before)
  const b = tokens(after)
  if (a.length * b.length > MAX_PAIRS) {
    return { before: [{ text: before, changed: true }], after: [{ text: after, changed: true }] }
  }
  const word = (token: string) => token.trimEnd()
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = word(a[i]) === word(b[j]) ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }
  const keptA = new Array<boolean>(a.length).fill(false)
  const keptB = new Array<boolean>(b.length).fill(false)
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (word(a[i]) === word(b[j])) {
      keptA[i++] = true
      keptB[j++] = true
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++
    else j++
  }
  const runs = (list: string[], kept: boolean[]) =>
    list.reduce<Run[]>((out, token, index) => {
      const changed = !kept[index]
      const last = out[out.length - 1]
      if (last && last.changed === changed) last.text += token
      else out.push({ text: token, changed })
      return out
    }, [])
  return { before: runs(a, keptA), after: runs(b, keptB) }
}

function Marked({ runs, kind }: { runs: Run[]; kind: 'removed' | 'added' }) {
  return runs.map((run, index) => {
    if (!run.changed) return <span key={index}>{run.text}</span>
    const words = run.text.trimEnd()
    const space = run.text.slice(words.length)
    const Tag = kind === 'removed' ? 'del' : 'ins'
    return (
      <span key={index}>
        <Tag
          className={cn(
            'text-ink-900 decoration-ink-900 decoration-2',
            // Added words are underlined twice: one underline says "you can act here", and these words do not act.
            kind === 'removed' ? 'line-through' : 'underline decoration-double underline-offset-[0.25em]'
          )}
        >
          <span className="sr-only">{kind}: </span>
          {words}
        </Tag>
        {space}
      </span>
    )
  })
}

export interface ChangesProps {
  before: { label: ReactNode; text: string }
  after: { label: ReactNode; text: string }
  /** `words` for text a participant reads (serif); `interface` for instructions and labels. */
  voice?: 'words' | 'interface'
  lang?: string
}

/**
 * Two versions of one text, one after the other under their labels, with
 * the words that differ marked: struck through in the earlier text and
 * underlined twice in the later one, and said as "removed" and "added" to a
 * screen reader. For display only; it changes nothing.
 */
export function Changes({ before, after, voice = 'interface', lang }: ChangesProps) {
  const runs = compareWords(before.text, after.text)
  const body = (content: ReactNode) =>
    voice === 'words' ? (
      <Verbatim size="prose" lang={lang} className="text-ink-700">
        {content}
      </Verbatim>
    ) : (
      <p lang={lang} className="font-sans text-body text-ink-700">
        {content}
      </p>
    )
  return (
    <div className="space-y-3">
      <div>
        <p className="font-sans text-meta font-bold text-ink-900">{before.label}</p>
        {body(<Marked runs={runs.before} kind="removed" />)}
      </div>
      <div>
        <p className="font-sans text-meta font-bold text-ink-900">{after.label}</p>
        {body(<Marked runs={runs.after} kind="added" />)}
      </div>
    </div>
  )
}
