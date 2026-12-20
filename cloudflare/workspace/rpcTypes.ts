// RPC input/outcome shapes for WorkspaceStore methods that are not already
// defined by WorkspaceMethods (src/lib/storage/methods.ts). Everything here
// must be structured-clone safe plain data.

import type { BackupImportManifest } from '../../src/lib/backup/format';
import type * as Methods from '../../src/lib/storage/methods';
import type {
  MaintenanceState,
  ParticipantLink,
  WorkspaceHoldReason,
} from '../../src/lib/storage/types';

// ---------- Operator ----------

export type OperatorStatusOutcome =
  | {
      status: 'ok';
      workspaceId: string;
      schemaVersion: number;
      maintenance: { state: MaintenanceState; version: number };
      epoch: { activated: string; configuredMatches: boolean };
      counts: Record<string, number>;
      jobs: { pending: number; claimed: number; started: number; recoveryRequired: number; oldestActiveAgeMs: number | null };
      alarm: { scheduledAt: number | null };
    }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type MaintenanceTransitionInput = {
  expectedState: MaintenanceState;
  expectedVersion: number;
  nextState: MaintenanceState;
  /** Required to freeze while attempts are in flight (claimed → pending, started → recovery-required). */
  classifyInFlight?: boolean;
  now: number;
};

export type MaintenanceTransitionOutcome =
  | { status: 'transitioned'; state: MaintenanceState; version: number }
  | { status: 'already'; state: MaintenanceState; version: number }
  | { status: 'conflict'; state: MaintenanceState; version: number }
  | { status: 'in-flight'; claimed: number; started: number; explorations?: number; interviews?: number }
  | { status: 'invalid-transition' }
  /** A converted workspace opens only once someone is an installation owner. */
  | { status: 'no-installation-owner' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type BackupPageInput = {
  /** Watermark captured by the first page; every later page must match it. */
  watermark: { maintenanceVersion: number; mutationSeq: number } | null;
  family: string;
  cursor: string | null;
  pageSize: number;
};

export type BackupPageOutcome =
  | {
      status: 'ok';
      watermark: { maintenanceVersion: number; mutationSeq: number };
      family: string;
      rows: unknown[];
      nextCursor: string | null;
      families: string[];
      schemaVersion: number;
      workspaceId: string;
    }
  | { status: 'not-frozen' }
  | { status: 'watermark-changed' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type BackupImportInput = {
  /** importManifestOf(validated backup manifest): binds every chunk to its descriptor. */
  manifest: BackupImportManifest;
  chunk: { family: string; index: number; sha256: string; rows: unknown[] } | null;
  /** Final call: validate references/counts and keep dispatch suspended. */
  finalize?: boolean;
  now: number;
};

export type BackupImportOutcome =
  | { status: 'accepted'; family: string; index: number; duplicate: boolean }
  | { status: 'finalized'; counts: Record<string, number> }
  | { status: 'rejected'; errorClass: string; counts?: Record<string, number> }
  | { status: 'not-empty' }
  | { status: 'not-recovery' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type ActivateEpochInput = {
  /** The currently activated epoch the operator observed (compare-and-set). */
  expectedActivatedEpoch: string;
  now: number;
};

export type ActivateEpochOutcome =
  | { status: 'activated'; reconciledJobs: number }
  | { status: 'already-active' }
  | { status: 'conflict' }
  | { status: 'not-recovery' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

export type RestoreBookmarkInput = {
  /** The held state (`frozen` or `recovery`) and version status reported (compare-and-set). */
  expectedState: MaintenanceState;
  expectedVersion: number;
  /** Exactly one of `bookmark` and `at` (epoch ms, resolved to a bookmark by the object). */
  bookmark: string | null;
  at: number | null;
  now: number;
};

export type RestoreBookmarkOutcome =
  /** The next session opens on `bookmark`; restoring `undoBookmark` reverses it. */
  | { status: 'scheduled'; bookmark: string; undoBookmark: string }
  | { status: 'conflict'; state: MaintenanceState; version: number }
  /** The workspace is not `frozen` or `recovery`. */
  | { status: 'not-held'; state: MaintenanceState; version: number }
  /** The configured epoch is invalid, still the activated one, or one this object already replaced. */
  | { status: 'epoch-not-rotated' }
  /** The platform refused the time or bookmark; nothing was scheduled. */
  | { status: 'bookmark-refused' }
  | { status: 'invalid-request' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable' };

// ---------- 6.0 shapes only the object sees ----------

/** `createLink` as the object receives it: the client minted the code and sends only its digest. */
export type CreateLinkRpcInput = Methods.CreateLinkInput & { linkId: string };
export type CreateLinkRpcReply =
  | Exclude<Methods.CreateLinkReply, { status: 'created' }>
  | { status: 'created'; link: ParticipantLink }
  /** The digest is already a link's: the client mints another code once. */
  | { status: 'id-collision' };

/** `enterLink` as the object receives it: the code's digest, never the code. */
export type EnterLinkRpcInput = Omit<Methods.EnterLinkInput, 'code'> & { linkId: string };

// ---------- V9 thinking-effort skew-gated RPC shapes ----------

export type SaveRevisionV9RpcInput = Methods.SaveRevisionInput;
export type SaveInterviewProtocolV9RpcInput = Methods.SaveInterviewProtocolInput;
export type SaveAnalysisProtocolV9RpcInput = Methods.SaveAnalysisProtocolInput;
export type RequestReadingV9RpcInput = Methods.RequestReadingInput;
export type RequestCrossCaseV9RpcInput = Methods.RequestCrossCaseInput;
