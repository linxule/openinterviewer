// A study's colour, as data: which of the palette's colours a study stands
// on. The researcher's pages, the participant's pages and the Durable Object
// all ask `studyGround`, so a study is one colour everywhere. What each colour
// looks like, and the contrast rule it passes, is `src/components/ui/grounds.ts`.
// This file imports nothing, so the object and Node can read it.

/** In the order a project hands them out: round the spectrum, light and deep alternating. */
export const GROUNDS = ['vermilion', 'forest', 'marigold', 'cobalt', 'pink', 'teal', 'orange', 'violet', 'mint', 'plum', 'sky', 'lime'] as const;

export type Ground = (typeof GROUNDS)[number];

export function isGround(value: unknown): value is Ground {
  return typeof value === 'string' && (GROUNDS as readonly string[]).includes(value);
}

/** The colour a study's id gives it: the same every time, so a study that holds none (one upgraded from 5.x) needs nothing written. */
export function groundOf(studyId: string): Ground {
  let hash = 2166136261;
  for (let index = 0; index < studyId.length; index += 1) {
    hash ^= studyId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return GROUNDS[(hash >>> 0) % GROUNDS.length];
}

/** A study's colour: the one its protocol holds, or the one its id gives it. The only place a study's colour is decided. */
export function studyGround(studyId: string, stored?: Ground | null): Ground {
  return stored ?? groundOf(studyId);
}

/**
 * The colour a new study starts on: the first in the order that no other study
 * in the project stands on, so twelve studies are twelve colours; after
 * twelve, the one used least, earliest in the order.
 */
export function nextGround(taken: readonly Ground[]): Ground {
  const count = new Map<Ground, number>(GROUNDS.map((ground) => [ground, 0]));
  for (const ground of taken) count.set(ground, (count.get(ground) ?? 0) + 1);
  let best: Ground = GROUNDS[0];
  for (const ground of GROUNDS) if ((count.get(ground) ?? 0) < (count.get(best) ?? 0)) best = ground;
  return best;
}
