import type { Transcript } from '@/lib/storage/methods';
import type { TranscriptTurn } from './locate';

const V5_ROLES = { user: 'participant', ai: 'interviewer', system: 'system' } as const;

/** A 5.x message as a position; an entry that is not a message keeps its place and holds no words. */
function v5Position(message: unknown): TranscriptTurn {
  const { role, content }: { role?: unknown; content?: unknown } = typeof message === 'object' && message !== null ? message : {};
  return typeof role === 'string' && Object.hasOwn(V5_ROLES, role) && typeof content === 'string'
    ? { role: V5_ROLES[role as keyof typeof V5_ROLES], text: content }
    : { role: 'system', text: '' };
}

/**
 * Every position of a kept interview's transcript, in order: a span's or a
 * model quote's `turn` n is entry n - 1. A 5.x system message keeps its
 * position, and an unreadable record has none. The object and the browser
 * both number turns with this, so a passage marked on screen lands where the
 * object looks for it.
 */
export function positionsOf(transcript: Transcript): TranscriptTurn[] {
  if (transcript.kind === 'turns' || transcript.kind === 'imported') {
    return transcript.turns.map(({ role, text }) => ({ role, text }));
  }
  const messages: unknown = transcript.kind === 'v5' ? transcript.record.transcript : [];
  return Array.isArray(messages) ? messages.map(v5Position) : [];
}

/**
 * 1-based turn index to recording offset in milliseconds for an imported
 * transcript. Returns an empty map for non-imported or missing transcripts.
 */
export function turnOffsetsOf(transcript: Transcript | null | undefined): ReadonlyMap<number, number> {
  const offsets = new Map<number, number>();
  if (transcript?.kind !== 'imported') return offsets;
  transcript.turns.forEach((turn, index) => {
    if (typeof turn.offsetMs === 'number' && Number.isSafeInteger(turn.offsetMs) && turn.offsetMs >= 0) {
      offsets.set(index + 1, turn.offsetMs);
    }
  });
  return offsets;
}
