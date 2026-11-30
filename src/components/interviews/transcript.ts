import type { TranscriptTurn } from '@/lib/reading/locate';

/** The interviewer's words that drew out turn `turn`: the nearest question before it, or null. */
export function questionBefore(all: readonly TranscriptTurn[], turn: number): string | null {
  for (let index = turn - 2; index >= 0; index -= 1) {
    if (all[index].role === 'interviewer') return all[index].text;
  }
  return null;
}
