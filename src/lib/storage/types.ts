// WorkspaceStorePort: the workspace storage boundary. Only complete domain
// operations cross it, and each has its own closed result union.
//
// Vocabulary: `not-found` is a confirmed miss; `unavailable` means storage
// could not establish a result (for a mutation it may still have committed —
// callers replay with the same identity); `ambiguous` is an explicitly
// possibly-committed mutation. Neither is ever converted to success.

import type {
  StoredAggregateSynthesis,
  StoredInterview,
  StoredStudy,
  StudyConfig,
  StudyListItem,
} from '@/types';
import type {
  AcceptAnalysisRetryInput,
  AcceptAnalysisRetryOutcome,
  FrozenAnalysisInput,
  ReadAnalysisStatusOutcome,
} from './analysisProtocol';
import type { AdmissionIdentity } from '../runtime/workerInvocation';
import type { ExplorationAnswer, ExplorationStorePort, FollowupDraftStorePort } from '../exploration/types';

// ---------- Loads ----------

export type StudyLoadResult =
  | { status: 'found'; study: StoredStudy }
  | { status: 'not-found' }
  | { status: 'unavailable' };

export type InterviewLoadResult =
  | { status: 'found'; interview: StoredInterview }
  | { status: 'not-found' }
  | { status: 'unavailable' };

export type AggregateLoadResult =
  | { status: 'found'; aggregate: StoredAggregateSynthesis }
  | { status: 'not-found' }
  | { status: 'unavailable' };

export type CollectionLoadResult<T> =
  | { status: 'ok'; items: T[] }
  | { status: 'too-large'; count: number; maximum: number }
  | { status: 'unavailable' };

export const MAINTENANCE_STATES = ['open', 'draining', 'frozen', 'recovery'] as const;
export type MaintenanceState = (typeof MAINTENANCE_STATES)[number];

export function isMaintenanceState(value: unknown): value is MaintenanceState {
  return typeof value === 'string' && (MAINTENANCE_STATES as ReadonlyArray<string>).includes(value);
}

/**
 * Operation classes of the maintenance matrix, enforced by the store's gate
 * (cloudflare/workspace/context.ts) and mirrored by route prechecks.
 * - read: researcher/operator reads; allowed in every state.
 * - participant-entry: link exchange / new collection starts; open only.
 * - participant-session: consent, admission, save by an existing session; open or draining.
 * - researcher-mutation: study/link/aggregate/sample writes and analysis retries; open only.
 * - researcher-ai: researcher AI budget charges before a paid researcher
 *   call; open or draining, the states a paid no-write call runs in.
 * - job-settlement: dispatch, claim, start, finish; open or draining.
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

// ---------- Studies ----------

export type CreateStudyInput = {
  /** sha256 digest of the scoped Idempotency-Key (never the raw key). */
  idempotencyKeyDigest: string;
  /** createFingerprint(config): identifies the intent bound to the key. */
  fingerprint: string;
  /** Study minted outside any retried transaction (id and time are stable). */
  candidate: StoredStudy;
};

export type CreateStudyOutcome =
  | { status: 'created'; study: StoredStudy; replayed: boolean }
  | { status: 'key-reuse' }
  | { status: 'key-consumed' }
  | { status: 'conflict' }
  | { status: 'quota' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' }
  | { status: 'ambiguous' };

export type StudyMutationOutcome =
  | { status: 'updated'; study: StoredStudy }
  | { status: 'conflict' }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'ambiguous' }
  | { status: 'held'; reason: WorkspaceHoldReason };

export type DeleteStudyStatus =
  | 'deleted'
  | 'conflict'
  | 'unavailable'
  | 'ambiguous';

export type DeleteStudyOutcome =
  | {
      status: DeleteStudyStatus;
      success: boolean;
      error?: string;
      reason?: 'ambiguous';
    }
  | { status: 'held'; reason: WorkspaceHoldReason; success: false };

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
 * A participant link. The exchange reads its study, expiry and revocation;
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

/**
 * The researcher-facing view of a link. The opaque URL credential is never
 * stored, so it cannot be returned after the creation response.
 */
export interface ParticipantLinkMetadata {
  id: string;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
}

export type CreateLinkInput = {
  studyId: string;
  expiresAt: number | null;
  now: number;
};

export type CreateLinkOutcome =
  | { status: 'created'; code: string; link: ParticipantLink }
  | { status: 'quota-exceeded' }
  | { status: 'study-not-found' }
  | { status: 'links-disabled' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' }
  | { status: 'ambiguous' };

export type LinkLoadOutcome =
  | { status: 'found'; link: ParticipantLink }
  | { status: 'not-found' }
  | { status: 'expired' }
  | { status: 'revoked' }
  /** Exchange only: the link is live but the study's participant access is off. */
  | { status: 'paused' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type LinkListOutcome =
  | { status: 'ok'; links: ParticipantLinkMetadata[]; truncated: boolean }
  | { status: 'unavailable' };

export type LinkRevokeOutcome =
  | { status: 'revoked'; revokedAt: number }
  | { status: 'already-revoked' }
  | { status: 'not-found' }
  | { status: 'owner-conflict' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' }
  | { status: 'ambiguous' };

// ---------- Consent ----------

export interface ParticipantConsentRecord {
  version: 1;
  participantSessionId: string;
  studyId: string;
  studyRevision: number;
  consentHash: string;
  acceptedAt: number;
}

export type ConsentBinding = {
  participantSessionId: string;
  studyId: string;
  studyRevision: number;
  consentText: string;
};

export type RecordConsentOutcome =
  | { status: 'accepted'; consent: ParticipantConsentRecord }
  | { status: 'conflict' }
  | { status: 'unavailable' }
  | { status: 'held'; reason: WorkspaceHoldReason };

export type VerifyConsentOutcome =
  | { status: 'accepted'; consent: ParticipantConsentRecord }
  | { status: 'missing' }
  | { status: 'mismatch' }
  | { status: 'unavailable' };

// ---------- Participant admission (greeting/interview budgets) ----------

export type ParticipantRateLimitCounter = {
  key: string;
  maximum: number;
  windowSeconds: number;
};

/** One frozen row of a save's admission plan: a counter and the window it was planned in. */
export type PersistRatePlanRow = ParticipantRateLimitCounter & { windowStart: number };

export type AdmissionInput = {
  operation: 'greeting' | 'interview' | 'transcribe';
  /** Counters in LIMITS order; the store receives their keys as salted digests. */
  counters: ParticipantRateLimitCounter[];
  now: number;
};

export type AdmissionOutcome =
  | { status: 'admitted' }
  | { status: 'limited'; rejectedIndex: number; retryAfterSeconds: number }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

// ---------- Researcher AI budget ----------

/** Every researcher AI budget key starts with this; participant keys start with `rate-limit:`. */
export const RESEARCHER_AI_KEY_PREFIX = 'researcher-ai:';

export type ResearcherAiOperation = 'greeting' | 'interview' | 'transcribe' | 'synthesis' | 'aggregate' | 'followup' | 'analysis' | 'exploration';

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

// ---------- Completion ----------

export type PersistCompletedInterviewInput = {
  interview: StoredInterview;
  fingerprint: string;
  expectedStudyRevision: number;
  ratePlan: PersistRatePlanRow[];
  identity: { participantSessionId: string | null; linkId: string | null };
  /** The consent binding, re-verified at the write boundary. */
  consent: ConsentBinding;
  /** The first analysis generation's frozen inputs, committed with the interview. */
  initialAnalysis: FrozenAnalysisInput;
  now: number;
};

export type PersistCompletedInterviewOutcome =
  | { status: 'created' }
  | { status: 'duplicate' }
  | { status: 'conflict' }
  | { status: 'study-not-found' }
  | { status: 'links-disabled' }
  | { status: 'revision-stale' }
  | { status: 'rate-limited' }
  | { status: 'unavailable' }
  | { status: 'ambiguous' }
  | { status: 'link-inactive' }
  | { status: 'consent-required' }
  | { status: 'held'; reason: WorkspaceHoldReason };

// ---------- Aggregate ----------

export type SaveAggregateOutcome = 'saved' | 'too-large' | 'unavailable' | 'study-not-found' | 'held';

// ---------- Sample workspace ----------

export type SeedSampleInput = {
  studies: StoredStudy[];
  interviews: StoredInterview[];
  now: number;
};

export type SeedSampleOutcome =
  | { status: 'seeded'; studiesSeeded: number; interviewsSeeded: number }
  | { status: 'already-seeded' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type ClearSampleInput = {
  studyIds: string[];
  interviewIds: string[];
};

export type ClearSampleOutcome =
  | { status: 'cleared'; studiesDeleted: number; interviewsDeleted: number }
  | { status: 'has-participant-data' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' }
  | { status: 'ambiguous' };

// ---------- Collections ----------

/**
 * How a study list carries each study: `full` is the whole stored study;
 * `summary` is a list item without the configuration beyond its name and
 * description.
 */
export type StudyListView = 'full' | 'summary';
export type StudyListEntry<V extends StudyListView> = V extends 'summary' ? StudyListItem : StoredStudy;

export type ListInterviewsInput =
  | { scope: 'study'; studyId: string; maximum: number }
  | { scope: 'all'; maximum: number };

// ---------- Export snapshots ----------

export type ExportBegin =
  | { status: 'ok'; sequence: number; count: number; studyIds: string[] }
  | { status: 'empty' }
  | { status: 'too-large'; count: number; maximum: number }
  | { status: 'unavailable' };

export type ExportPage =
  | { status: 'ok'; interviews: StoredInterview[]; aggregates: StoredAggregateSynthesis[]; explorations?: ExplorationAnswer[]; nextCursor: string | null }
  | { status: 'changed' }
  | { status: 'unavailable' };

// ---------- Aggregate inputs ----------

export type AggregateInputsPage =
  | { status: 'ok'; interviews: StoredInterview[]; nextCursor: string | null; totalEligible: number }
  | { status: 'unavailable' };

export interface WorkspaceStorePort {
  readonly projects: import('../projects/types').ProjectsStorePort;
  readonly exploration: ExplorationStorePort;
  readonly followupDraft: FollowupDraftStorePort;

  readiness(): Promise<StoreReadiness>;

  getStudy(studyId: string): Promise<StudyLoadResult>;
  /** Newest first, in the requested view; more than `maximum` is too-large. */
  listStudies<V extends StudyListView>(
    maximum: number,
    options: { view: V },
  ): Promise<CollectionLoadResult<StudyListEntry<V>>>;
  createStudy(input: CreateStudyInput): Promise<CreateStudyOutcome>;
  replaceStudyConfig(input: {
    studyId: string;
    expectedRevision: number;
    config: StudyConfig;
    now: number;
  }): Promise<StudyMutationOutcome>;
  setStudyLinksEnabled(input: {
    studyId: string;
    enabled: boolean;
    now: number;
  }): Promise<StudyMutationOutcome>;
  deleteStudy(input: {
    studyId: string;
    now: number;
    deleteInterviews?: boolean;
    expectedRevision?: number;
  }): Promise<DeleteStudyOutcome>;

  createParticipantLink(input: CreateLinkInput): Promise<CreateLinkOutcome>;
  /** Link exchange: resolves the opaque code (digest lookup; raw code never stored). */
  resolveParticipantLinkByCode(input: { code: string; now: number; purpose: 'exchange' }): Promise<LinkLoadOutcome>;
  getParticipantLinkById(input: { linkId: string; now: number }): Promise<LinkLoadOutcome>;
  listParticipantLinks(input: { studyId: string; maximum: number; now: number }): Promise<LinkListOutcome>;
  revokeParticipantLink(input: { studyId: string; linkId: string; now: number }): Promise<LinkRevokeOutcome>;

  recordConsent(input: ConsentBinding & { now: number }): Promise<RecordConsentOutcome>;
  verifyConsent(input: ConsentBinding & { now: number }): Promise<VerifyConsentOutcome>;
  admitParticipantRequest(input: AdmissionInput): Promise<AdmissionOutcome>;
  /**
   * Check every researcher AI counter, then charge every one, atomically,
   * before a researcher-initiated provider call.
   */
  admitResearcherAiRequest(input: ResearcherAiAdmissionInput): Promise<AdmissionOutcome>;

  persistCompletedInterview(input: PersistCompletedInterviewInput): Promise<PersistCompletedInterviewOutcome>;

  getInterview(interviewId: string): Promise<InterviewLoadResult>;
  listInterviews(input: ListInterviewsInput): Promise<CollectionLoadResult<StoredInterview>>;

  getAggregate(studyId: string): Promise<AggregateLoadResult>;
  saveAggregate(aggregate: StoredAggregateSynthesis): Promise<SaveAggregateOutcome>;

  seedSampleWorkspace(input: SeedSampleInput): Promise<SeedSampleOutcome>;
  clearSampleWorkspace(input: ClearSampleInput): Promise<ClearSampleOutcome>;

  /**
   * `budget` is the researcher `analysis` counters: the store charges them
   * only when it allocates a new generation, so a receipt replay, an existing
   * active generation or any refusal is never charged.
   */
  acceptAnalysisRetry(input: Omit<AcceptAnalysisRetryInput, 'requestKeyDigest' | 'requestFingerprint' | 'budget'> & {
    rawIdempotencyKey: string;
    budget: ResearcherAiCounter[];
  }): Promise<AcceptAnalysisRetryOutcome>;
  readAnalysisStatus(input: { studyId: string; interviewId: string }): Promise<ReadAnalysisStatusOutcome>;

  beginExport(input: { maximum: number; studyId?: string }): Promise<ExportBegin>;
  readExportPage(input: { sequence: number; cursor: string | null; pageSize: number; maxPageBytes: number; studyId?: string }): Promise<ExportPage>;
  verifyExportSequence(input: { sequence: number; studyId?: string }): Promise<'unchanged' | 'changed' | 'unavailable'>;

  readAggregateInputs(input: {
    studyId: string;
    studyRevision: number;
    cursor: string | null;
    pageSize: number;
    maxPageBytes: number;
  }): Promise<AggregateInputsPage>;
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

// ---------- Researcher sign-in budget ----------

/** Per-client attempts counted in one window opened by the first counted attempt. */
export const LOGIN_CLIENT_MAX_FAILURES = 10;
export const LOGIN_CLIENT_WINDOW_SECONDS = 15 * 60;
/** Attempts counted across every client in one window opened by the first counted attempt. */
export const LOGIN_GLOBAL_MAX_FAILURES = 200;
export const LOGIN_GLOBAL_WINDOW_SECONDS = 60 * 60;

export type LoginBudgetInput = {
  /** The request's admission identity; the client digests it before it reaches storage. */
  identity: AdmissionIdentity | null;
  now: number;
};

export type LoginBudgetAdmitOutcome =
  | { status: 'admitted' }
  | { status: 'limited'; scope: 'client' | 'global'; retryAfterSeconds: number }
  | { status: 'unavailable' };

export type LoginBudgetRefundOutcome = { status: 'refunded' } | { status: 'unavailable' };

/**
 * The failed-sign-in budget, kept by the WorkspaceStore object.
 * `admitLoginAttempt` atomically refuses at the limit or counts the attempt,
 * before the password is compared; a correct password refunds it, so only
 * failures stay counted. Any doubt on admission is `unavailable` (the route
 * fails closed); a lost refund leaves the attempt counted.
 */
export interface LoginAttemptBudgetPort {
  admitLoginAttempt(input: LoginBudgetInput): Promise<LoginBudgetAdmitOutcome>;
  refundLoginAttempt(input: LoginBudgetInput): Promise<LoginBudgetRefundOutcome>;
}
