'use client';

import { useState } from 'react';
import { Button, Citation, Code as CodePart, Coordinate, Section } from '@/components/ui';
import { questionBefore } from '@/components/interviews/transcript';
import type { TranscriptTurn } from '@/lib/reading/locate';
import type { Code } from '@/lib/protocol/types';
import { codeLabel, type ShownPassage } from './shown';
import { S } from './strings';

export interface PassageIndexProps {
  /** The passages the page shows that have a place in the transcript and were not removed. */
  shown: readonly ShownPassage[];
  codebook: readonly Code[];
  transcript: readonly TranscriptTurn[];
  /** "Interview 12". */
  number: number;
  /** Goes to a turn in the transcript above and draws the trace beside it. */
  onShow: (turn: number) => void;
  className?: string;
}

/**
 * The interview's passages by code, each as a citation: it opens the exact
 * words and the question that drew them out, in place, and leads back to the
 * turn in the transcript.
 */
export function PassageIndex({ shown, codebook, transcript, number, onShow, className }: PassageIndexProps) {
  const [open, setOpen] = useState<string | null>(null);
  const rows = new Map<string, { code: ReturnType<typeof codeLabel> | null; passages: ShownPassage[] }>();
  // The codebook's order first, then the model's proposals, then passages with no code.
  const rank = (entry: ShownPassage) => {
    if (!entry.code) return codebook.length + 1;
    return 'codeId' in entry.code ? codebook.findIndex((code) => code.id === (entry.code as { codeId: string }).codeId) : codebook.length;
  };
  for (const entry of [...shown].sort((a, b) => rank(a) - rank(b) || a.passage.span!.turn - b.passage.span!.turn || a.passage.span!.start - b.passage.span!.start)) {
    const code = entry.code ? codeLabel(entry.code, codebook) : null;
    const key = code ? `${code.proposed}:${code.label}` : '';
    const row = rows.get(key) ?? { code, passages: [] };
    row.passages.push(entry);
    rows.set(key, row);
  }
  if (rows.size === 0) return null;

  return (
    <Section id="passages" title={S.index.title} className={className}>
      <ul className="font-sans">
        {[...rows.entries()].map(([key, row]) => (
          <li key={key} className="border-b border-ink-200 py-3 text-body first:border-t">
            {row.code ? <CodePart label={row.code.label} proposed={row.code.proposed} /> : <span className="text-ink-500">{S.index.noCode}</span>}
            {row.passages.map(({ passage }) => {
              const turn = passage.span!.turn;
              return (
                <Citation
                  key={passage.id}
                  label={S.index.citation(turn)}
                  question={questionBefore(transcript, turn) ?? S.index.noQuestion}
                  open={open === passage.id}
                  onOpenChange={(next) => setOpen(next ? passage.id : null)}
                  className="ml-2"
                >
                  <span className="block text-words text-ink-900">{`“${passage.text}”`}</span>
                  <Coordinate className="mt-2 block">{S.index.coordinate(number, turn)}</Coordinate>
                  <Button variant="text" className="-ml-1 mt-1" onClick={() => onShow(turn)}>{S.index.show}</Button>
                </Citation>
              );
            })}
          </li>
        ))}
      </ul>
    </Section>
  );
}
