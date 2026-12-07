// WorkspaceStorePort: the workspace storage boundary for readiness, researcher
// AI budget admission and the exploration notebook; all other 6.0 operations
// live on WorkspaceMethods (./methods.ts).
//
// Vocabulary: `not-found` is a confirmed miss; `unavailable` means storage
// could not establish a result; `ambiguous` is an explicitly possibly-committed
// mutation. Neither is ever converted to success.

import type { Actor } from '../people/types';
import type { ExplorationStorePort, FollowupDraftStorePort } from '../exploration/types';

/** An Idempotency-Key a client sends with a paid or mutating request: the one rule, on both sides of the RPC. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;

export const MAINTENANCE_STATES = ['open', 'draining', 'frozen', 'recovery'] as const;
export type MaintenanceState = (typeof MAINTENANCE_STATES)[number];

export function isMaintenanceState(value: unknown): value is MaintenanceState {
  return typeof value === 'string' && (MAINTENANCE_STATES as ReadonlyArray<string>).includes(value);
}

/**
 * Operation classes of the maintenance matrix, enforced by the store's gate
 * (cloudflare/workspace/context.ts) and mirrored by route prechecks.
 * - read: researcher/operator reads; allowed in every state.
 * - participant-entry: link entry / new collection starts; open only.
 * - participant-session: consent, turns, transcription and endings by an existing session; open or draining.
 * - researcher-mutation: study/link/memo/passage/decision/sample writes; open only.
 * - researcher-ai: researcher AI budget charges before a paid researcher
 *   call; open or draining, the states a paid no-write call runs in.
 * - job-settlement: dispatch, claim, start, settle; open or draining.
 * - first-owner: the operator names the installation's first owner; a write
 *   allowed in every state, because the upgrade does it while frozen.
 */
export type OperationClass =
  | 'read'
  | 'participant-entry'
  | 'participant-session'
  | 'researcher-mutation'
  | 'researcher-ai'
  | 'job-settlement'
  | 'first-owner';

/** The maintenance states in which each operation class may proceed. */
export const OPERATION_STATES: Readonly<Record<OperationClass, ReadonlyArray<MaintenanceState>>> = {
  read: MAINTENANCE_STATES,
  'participant-entry': ['open'],
  'participant-session': ['open', 'draining'],
  'researcher-mutation': ['open'],
  'researcher-ai': ['open', 'draining'],
  'job-settlement': ['open', 'draining'],
  'first-owner': MAINTENANCE_STATES,
};

/**
 * Why the workspace refuses work. `workspace-unconfigured`: the running
 * version lacks a valid WORKSPACE_ID or recovery epoch, so a fresh object
 * cannot initialize yet (for example the version before the installer's
 * secret upload). Distinct from an identity mismatch: supplying the
 * configuration resolves it without operator repair.
 */
export const WORKSPACE_HOLD_REASONS = [
  'maintenance',
  'schema-unsupported',
  'workspace-identity-mismatch',
  'workspace-uninitialized',
  'workspace-unconfigured',
  'recovery-epoch-mismatch',
] as const;
export type WorkspaceHoldReason = (typeof WORKSPACE_HOLD_REASONS)[number];

export function isWorkspaceHoldReason(value: unknown): value is WorkspaceHoldReason {
  return typeof value === 'string' && (WORKSPACE_HOLD_REASONS as ReadonlyArray<string>).includes(value);
}

export type StoreReadiness =
  | { status: 'ready'; maintenance: MaintenanceState }
  | { status: 'unavailable' }
  | { status: 'held'; reason: WorkspaceHoldReason; maintenance?: MaintenanceState };

// ---------- Participant links ----------

/** A link label's length bound, in UTF-16 code units. */
export const MAX_LINK_LABEL_CHARS = 80;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** The label a link gets when the researcher leaves it blank, and every 5.x link's label: "Link made 2 Dec 2026" (UTC). */
export function defaultLinkLabel(createdAt: number): string {
  const date = new Date(createdAt);
  return `Link made ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * A participant link. Entry reads its study, expiry and revocation;
 * the study's link list reads its label. The opaque code is never stored.
 */
export interface ParticipantLink {
  id: string;
  studyId: string;
  /** The researcher's name for the link, 1 to MAX_LINK_LABEL_CHARS. */
  label: string;
  createdAt: number;
  /** Chosen when the link is made; null when it does not expire. */
  expiresAt: number | null;
  revokedAt: number | null;
}

// ---------- Budgets ----------

export type ParticipantRateLimitCounter = {
  key: string;
  maximum: number;
  windowSeconds: number;
};

export type AdmissionOutcome =
  | { status: 'admitted' }
  | { status: 'limited'; rejectedIndex: number; retryAfterSeconds: number }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

/** Every researcher AI budget key starts with this; participant keys start with `rate-limit:`. */
export const RESEARCHER_AI_KEY_PREFIX = 'researcher-ai:';

export type ResearcherAiOperation =
  | 'greeting'
  | 'interview'
  | 'transcribe'
  | 'synthesis'
  | 'aggregate'
  | 'followup'
  | 'analysis'
  | 'exploration';

/**
 * One researcher budget scope. Keys start with `researcher-ai:` (never a
 * participant `rate-limit:` key); the store receives them salted and digested.
 */
export type ResearcherAiCounter = ParticipantRateLimitCounter;

export type ResearcherAiAdmissionInput = {
  operation: ResearcherAiOperation;
  /** Counters in RESEARCHER_AI_POLICY scope order. */
  counters: ResearcherAiCounter[];
  now: number;
};

export interface WorkspaceStorePort {
  exploration(actor: Actor): ExplorationStorePort;
  followupDraft(actor: Actor): FollowupDraftStorePort;

  readiness(): Promise<StoreReadiness>;
  /**
   * Check every researcher AI counter, then charge every one, atomically,
   * before a researcher-initiated provider call.
   */
  admitResearcherAiRequest(input: ResearcherAiAdmissionInput): Promise<AdmissionOutcome>;
}

// ---------- Point-in-time restore ----------

/** How far back Durable Object point-in-time recovery reaches. */
export const RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const RESTORE_BOOKMARK = /^[0-9A-Za-z][0-9A-Za-z._-]{0,255}$/;

/**
 * A point-in-time recovery bookmark as the platform prints it (an opaque,
 * mostly alphanumeric string with dashes), bounded before it reaches storage.
 */
export function isRestoreBookmark(value: unknown): value is string {
  return typeof value === 'string' && RESTORE_BOOKMARK.test(value);
}
