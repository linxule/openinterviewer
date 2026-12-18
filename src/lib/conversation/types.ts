import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { ProfileFieldStatus } from '@/types';

/** Endings that make an interview complete: always kept, and its first reading is queued. */
export const COMPLETE_ENDINGS = [
  'concluded',            // the interviewer closed the conversation
  'finished',             // the participant chose Finish
] as const;

/** Endings kept only when the session's revision says `unfinished: 'keep'`. */
export const UNFINISHED_ENDINGS = [
  'lapsed',               // 24 hours without a turn, or 7 days after consent
  'ended-by-researcher',  // the "end interviews in progress" action
  'link-revoked',
] as const;

export const ENDINGS = [...COMPLETE_ENDINGS, ...UNFINISHED_ENDINGS] as const;
export type Ending = (typeof ENDINGS)[number];

/** The participant's "Leave and delete": no interview row, turns deleted. */
export type SessionEnd = Ending | 'withdrawn';

/** One participant's conversation. Read on every participant request, by the lapse sweep and by the in-progress count. */
export interface Session {
  /** SHA-256 of the opaque id the participant's HttpOnly cookie carries. */
  idDigest: string;
  studyId: string;
  /** Revoking this link ends the session. */
  linkId: string;
  /** The revision whose consent page was offered and accepted; every turn runs under it. */
  revision: number;
  language: InterviewLanguage;
  acceptedAt: number;
  /** The lapse sweep ends the session 24 hours after this. */
  lastTurnAt: number;
  /** When the session ends at the latest; the participant cookie expires then. */
  endsBy: number;
  ended?: { at: number; how: SessionEnd };
}

/** Plain provenance recorded when a researcher imports a human-conducted or field transcript. */
export interface ImportedProvenance {
  at: number;
  by: string;
  conductedAt: number | null;
  sourceLabel: string | null;
}

/** A kept interview. Lists, counts, the export and readings read it. */
export interface Interview {
  id: string;
  studyId: string;
  /**
   * The interview's number in its study, assigned when it is kept (a 5.x
   * interview's at the upgrade, in creation order) and never reused. People,
   * the agent and the export refer to it as "Interview 12".
   */
  number: number;
  /** How the session ended; null for a 5.x or imported interview. */
  ended: { sessionDigest: string; how: Ending; at: number } | null;
  /** Present on a human-conducted transcript imported by a researcher; absent on 6.0 sessions and 5.x records. */
  imported?: ImportedProvenance;
}

/** What the interviewer reports about one profile item. `fieldId` is the profile guide item's id. */
export interface ProfileUpdate {
  fieldId: string;
  value: string | null;
  status: Exclude<ProfileFieldStatus, 'pending'>;
}

/** One answer's length bound, in UTF-16 code units: the answer box and the object both read it. */
export const MAX_ANSWER_CHARS = 20_000;

/** Total character bound across all turns of one imported transcript, in UTF-16 code units. */
export const MAX_IMPORTED_TRANSCRIPT_CHARS = 400_000;

/** One turn of a human-conducted or field transcript imported into a study. */
export interface ImportedTurn {
  seq: number;
  role: 'participant' | 'interviewer';
  text: string;
  /** Original speaker label from the source transcript, when recorded. */
  speaker: string | null;
  /** Milliseconds from the start of the recording, when recorded. */
  offsetMs?: number | null;
}

/**
 * One stored turn. The interviewer's prompt, resume, the transcript, readings
 * and the export read it; it is written once and never copied.
 */
export type Turn =
  | {
      seq: number;
      at: number;
      role: 'participant';
      text: string;
      /** The browser's id for this answer; a redelivery with the same id is the same answer. */
      messageId: string;
    }
  | {
      seq: number;
      at: number;
      role: 'interviewer';
      text: string;
      /** Guide ids the model reports as covered by the last answer. */
      covered: string[];
      /** Seqs of participant turns the model means to come back to. */
      revisit: number[];
      profile: ProfileUpdate[];
      /** The model closed the conversation; the session ends as `concluded`. */
      concludes: boolean;
      execution: Execution;
    };

/**
 * What made one interviewer turn. The requested provider, model and effort
 * are read from the session's revision and the release's effort rule.
 */
export interface Execution {
  /** The package version and commit the Worker was built from; the export maps it to the code-owned prompt text. */
  release: string;
  /** The model the provider's response named; null when it named none. */
  model: string | null;
  /** The provider OpenRouter routed the request to; null for every other provider. */
  routedProvider: string | null;
}
