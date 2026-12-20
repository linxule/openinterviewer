import type { Ending } from '@/lib/conversation/types';
import type { ProjectRole } from '@/lib/people/types';

/** A study's six places, in the order the frame shows them. `segment` is the path after `/studies/[id]`. */
export const PLACES = [
  { id: 'overview', label: 'Overview', segment: '' },
  { id: 'interview-protocol', label: 'Interview protocol', segment: '/interview-protocol' },
  { id: 'interviews', label: 'Interviews', segment: '/interviews' },
  { id: 'analysis-protocol', label: 'Analysis protocol', segment: '/analysis-protocol' },
  { id: 'analysis', label: 'Analysis', segment: '/analysis' },
  { id: 'files', label: 'Files', segment: '/files' },
] as const;
export type Place = (typeof PLACES)[number]['id'];

/** The role as a person reads it: by what it lets them do. */
export const ROLE_WORDS: Record<ProjectRole, string> = {
  read: 'Can read',
  write: 'Can edit',
  owner: 'Owner',
};

/** Where a study stands, as its frame says it. */
export const STUDY_STATE_WORDS = {
  open: 'Taking participants',
  paused: 'Paused',
  unsaved: 'Not saved yet',
} as const;

/** How an interview ended, in words that claim no intent. */
export const ENDING_WORDS: Record<Ending, string> = {
  concluded: 'Complete',
  finished: 'Participant chose Finish',
  lapsed: 'Time limit reached',
  'ended-by-researcher': 'Ended from the study page',
  'link-revoked': 'Link revoked',
};

/**
 * A model reads; the researcher analyses. A model's output for one interview
 * is a reading, across interviews a comparison. "Analysis" names only the
 * place and the researcher's work.
 */
export const READING_WORDS = {
  by: 'Reading by',
  get: 'Get a new reading',
  none: 'No reading yet',
  openTranscript: 'Open transcript',
  comparison: 'Comparison',
} as const;

/** The browser tab's title for a place: "Interviews · Classroom AI, spring". */
export function placeTitle(heading: string, studyName: string): string {
  return `${heading} · ${studyName}`;
}
