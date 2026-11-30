// A kept interview's words as positions. A span's `turn` is a position's
// place in this list counted from 1, system messages of a 5.x record
// included, so a passage marked here lands where the object looks for it.
// A record that cannot be read has no positions.

import type { TranscriptTurn } from '@/lib/reading/locate';
import type { Transcript } from '@/lib/storage/methods';

const V5_ROLES = { user: 'participant', ai: 'interviewer', system: 'system' } as const;

export function positions(transcript: Transcript): TranscriptTurn[] {
  if (transcript.kind === 'turns') return transcript.turns.map((turn) => ({ role: turn.role, text: turn.text }));
  if (transcript.kind === 'v5') return transcript.record.transcript.map((message) => ({ role: V5_ROLES[message.role], text: message.content }));
  return [];
}

/** The interviewer's words that drew out turn `turn`: the nearest question before it, or null. */
export function questionBefore(all: readonly TranscriptTurn[], turn: number): string | null {
  for (let index = turn - 2; index >= 0; index -= 1) {
    if (all[index].role === 'interviewer') return all[index].text;
  }
  return null;
}
