import { isProjectOutcome } from '../projects/validation';
import type { ProjectsStorePort } from '../projects/types';
// WorkspaceStorePort client for the WorkspaceStore Durable Object (Cloudflare
// target). Portable module: it never imports Workers modules; it receives the
// namespace binding as an opaque structural value and uses only Web Crypto.
// Link codes, consent text and budget scope keys are digested here, so raw
// codes and client identities never reach storage.
//
// A thrown RPC is never success: reads map to `unavailable`, mutations to
// `ambiguous` where their union has it (the commit may have happened; callers
// replay with the same identity), otherwise `unavailable`. A reply whose status
// (or hold reason) is outside the operation's closed union is treated the same
// way: it is never passed through to a route.

import type { StoredAggregateSynthesis, StoredInterview } from '@/types';
import type {
  AcceptAnalysisRetryInput,
  AcceptAnalysisRetryOutcome,
  ReadAnalysisStatusOutcome,
} from './analysisProtocol';
import type {
  AdmissionInput,
  AdmissionOutcome,
  AggregateInputsPage,
  AggregateLoadResult,
  ClearSampleInput,
  ClearSampleOutcome,
  CollectionLoadResult,
  ConsentBinding,
  CreateLinkInput,
  CreateLinkOutcome,
  CreateStudyInput,
  CreateStudyOutcome,
  DeleteStudyOutcome,
  ExportBegin,
  ExportPage,
  InterviewLoadResult,
  LinkListOutcome,
  LoginAttemptBudgetPort,
  LoginBudgetAdmitOutcome,
  LoginBudgetInput,
  LoginBudgetRefundOutcome,
  LinkLoadOutcome,
  LinkRevokeOutcome,
  ListInterviewsInput,
  ParticipantLink,
  MaintenanceState,
  PersistCompletedInterviewInput,
  PersistCompletedInterviewOutcome,
  RecordConsentOutcome,
  ResearcherAiAdmissionInput,
  ResearcherAiCounter,
  SaveAggregateOutcome,
  SeedSampleInput,
  SeedSampleOutcome,
  StoreReadiness,
  StudyListEntry,
  StudyListView,
  StudyLoadResult,
  StudyMutationOutcome,
  VerifyConsentOutcome,
  WorkspaceHoldReason,
  WorkspaceStorePort,
} from './types';
import { RESEARCHER_AI_KEY_PREFIX } from './types';
import type { AdmissionIdentity } from '../runtime/workerInvocation';
import { signInBudgetSubject } from '../runtime/clientAddress';
import { logRequestEvent } from '../requestLog';
import type * as E from '../exploration/types';
import { isExplorationAnswer } from '../exploration/validation';
import { hmacSha256Hex, sha256Hex } from '../digest';
import type * as Methods from './methods';
import { METHOD_WRITES, type MethodInput, type MethodName, type MethodReply, type MethodTypes, type WorkspaceMethods } from './methods';

export type DurableWorkspaceConfig = {
  /** env.WORKSPACE_STORE (DurableObjectNamespace). */
  namespace: unknown;
  workspaceId: string;
  /** Empty means no jurisdiction restriction (required locally). */
  jurisdiction: '' | 'eu' | 'fedramp';
  /** RATE_LIMIT_SALT: salts budget scope keys before they reach storage. */
  rateLimitSalt: string;
};

type RpcMethod = (input?: unknown) => Promise<unknown>;
type WorkspaceStub = Record<string, RpcMethod>;
type NamespaceLike = {
  getByName(name: string): WorkspaceStub;
  jurisdiction?(jurisdiction: string): NamespaceLike;
};

const LINK_CODE = /^[A-Za-z0-9_-]{43}$/;
const LINK_ID = /^[a-f0-9]{64}$/;
const LINK_CODE_BYTES = 32;
/** Stored bytes requested per listInterviews page; the object caps it at its RPC-safe maximum. */
export const LIST_INTERVIEWS_PAGE_BYTES = 12 * 1024 * 1024;
/**
 * Serialized (UTF-8 JSON) interview bytes one listInterviews result may
 * assemble in a Worker, across all its pages. More is `too-large` (HTTP 413),
 * never a truncated list. The count maximum alone does not bound memory: 1,000
 * records at the 512,000-byte save cap are about 500 MB. The figure and its
 * sizing evidence are those of MAX_AGGREGATE_INPUT_BYTES (aggregateInputs.ts):
 * the live heap is 1.4-1.9x the input bytes, and a list route then holds its
 * JSON response as well, so 16 MiB is the most one request may take of a
 * 128 MB isolate shared with the OpenNext baseline and concurrent requests.
 * A workerd measurement against a deployed Worker remains a remote gate.
 */
export const MAX_LIST_INTERVIEWS_BYTES = 16 * 1024 * 1024;
/**
 * Stored bytes the object may load per listStudies page. A summary page
 * replies with list items projected from what it loaded, so the reply is
 * smaller than the budget; a full page replies with about the budget (the
 * object caps any page at 12 MiB and 1,000 rows).
 */
export const LIST_STUDIES_PAGE_BYTES = 4 * 1024 * 1024;
/**
 * Serialized (UTF-8 JSON) bytes one listStudies result may assemble in a
 * Worker, across all its pages, in either view; more is `too-large` (HTTP
 * 413), never a truncated list. Sized as MAX_LIST_INTERVIEWS_BYTES is. A
 * summary item carries the name (≤ 200 characters), the description
 * (≤ 10,000) and metadata, so 1,000 studies fit unless their descriptions
 * average more than about 16 KB of UTF-8 (roughly 5,500 characters of CJK
 * text). The full view fits only about 16 MiB of whole studies (some 130 at
 * the create body cap).
 */
export const MAX_LIST_STUDIES_BYTES = 16 * 1024 * 1024;

/** One collection page as the object returns it when the request carries `page`. */
type CollectionPage<T> =
  | { status: 'ok'; items: T[]; nextCursor: string | null; count: number }
  | { status: 'too-large'; count: number; maximum: number }
  | { status: 'unavailable' };

// ---------- Closed reply unions ----------

/**
 * Every status an operation's reply may carry. Mapped over the union's status
 * member, so the compiler rejects a table that misses or adds one.
 */
type StatusTable<T extends { status: string }> = { readonly [S in T['status']]: true };

const HOLD_REASONS: { readonly [R in WorkspaceHoldReason]: true } = {
  maintenance: true,
  'schema-unsupported': true,
  'workspace-identity-mismatch': true,
  'workspace-uninitialized': true,
  'workspace-unconfigured': true,
  'recovery-epoch-mismatch': true,
};

const MAINTENANCE_STATES: { readonly [S in MaintenanceState]: true } = {
  open: true,
  draining: true,
  frozen: true,
  recovery: true,
};

function isMember(table: object, key: unknown): boolean {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
}

/** A reply in the closed union; a `held` reply must also name a known hold reason. */
function inUnion(table: object): (value: unknown) => boolean {
  return (value) => {
    if (!isOutcome(value) || !isMember(table, value.status)) return false;
    return value.status !== 'held' || isMember(HOLD_REASONS, (value as { reason?: unknown }).reason);
  };
}

const READINESS: StatusTable<StoreReadiness> = { ready: true, unavailable: true, held: true };
const STUDY_LOAD: StatusTable<StudyLoadResult> = { found: true, 'not-found': true, unavailable: true };
const CREATE_STUDY: StatusTable<CreateStudyOutcome> = {
  created: true,
  'key-reuse': true,
  'key-consumed': true,
  conflict: true,
  quota: true,
  held: true,
  unavailable: true,
  ambiguous: true,
};
const STUDY_MUTATION: StatusTable<StudyMutationOutcome> = {
  updated: true,
  conflict: true,
  'not-found': true,
  unavailable: true,
  ambiguous: true,
  held: true,
};
const DELETE_STUDY: StatusTable<DeleteStudyOutcome> = {
  deleted: true,
  conflict: true,
  unavailable: true,
  ambiguous: true,
  held: true,
};
/** The object's link-creation reply: the port union less `ambiguous`, plus the digest collision it retries. */
const CREATE_LINK_REPLY: { readonly [S in Exclude<CreateLinkOutcome['status'], 'ambiguous'> | 'id-collision']: true } = {
  created: true,
  'id-collision': true,
  'quota-exceeded': true,
  'study-not-found': true,
  'links-disabled': true,
  held: true,
  unavailable: true,
};
const LINK_LOAD: StatusTable<LinkLoadOutcome> = {
  found: true,
  'not-found': true,
  expired: true,
  revoked: true,
  paused: true,
  held: true,
  unavailable: true,
};
const LINK_LIST: StatusTable<LinkListOutcome> = { ok: true, unavailable: true };
const LINK_REVOKE: StatusTable<LinkRevokeOutcome> = {
  revoked: true,
  'already-revoked': true,
  'not-found': true,
  'owner-conflict': true,
  held: true,
  unavailable: true,
  ambiguous: true,
};
const RECORD_CONSENT: StatusTable<RecordConsentOutcome> = { accepted: true, conflict: true, unavailable: true, held: true };
const VERIFY_CONSENT: StatusTable<VerifyConsentOutcome> = { accepted: true, missing: true, mismatch: true, unavailable: true };
const ADMISSION: StatusTable<AdmissionOutcome> = { admitted: true, limited: true, held: true, unavailable: true };
const PERSIST: StatusTable<PersistCompletedInterviewOutcome> = {
  created: true,
  duplicate: true,
  conflict: true,
  'study-not-found': true,
  'links-disabled': true,
  'revision-stale': true,
  'rate-limited': true,
  unavailable: true,
  ambiguous: true,
  'link-inactive': true,
  'consent-required': true,
  held: true,
};
const INTERVIEW_LOAD: StatusTable<InterviewLoadResult> = { found: true, 'not-found': true, unavailable: true };
const COLLECTION_PAGE: StatusTable<CollectionPage<unknown>> = { ok: true, 'too-large': true, unavailable: true };
const AGGREGATE_LOAD: StatusTable<AggregateLoadResult> = { found: true, 'not-found': true, unavailable: true };
const SAVE_AGGREGATE: { readonly [S in SaveAggregateOutcome]: true } = {
  saved: true,
  'too-large': true,
  unavailable: true,
  'study-not-found': true,
  held: true,
};
const SEED_SAMPLE: StatusTable<SeedSampleOutcome> = { seeded: true, 'already-seeded': true, held: true, unavailable: true };
const CLEAR_SAMPLE: StatusTable<ClearSampleOutcome> = {
  cleared: true,
  'has-participant-data': true,
  held: true,
  unavailable: true,
  ambiguous: true,
};
const ACCEPT_RETRY: StatusTable<AcceptAnalysisRetryOutcome> = {
  accepted: true,
  limited: true,
  existing: true,
  'already-complete': true,
  'state-changed': true,
  'key-conflict': true,
  'not-found': true,
  held: true,
  corrupt: true,
  unavailable: true,
};
const ANALYSIS_STATUS: StatusTable<ReadAnalysisStatusOutcome> = { ok: true, 'not-found': true, corrupt: true, unavailable: true };
const EXPORT_BEGIN: StatusTable<ExportBegin> = { ok: true, empty: true, 'too-large': true, unavailable: true };
const EXPORT_PAGE: StatusTable<ExportPage> = { ok: true, changed: true, unavailable: true };
const EXPORT_SEQUENCE: { readonly [S in Awaited<ReturnType<WorkspaceStorePort['verifyExportSequence']>>]: true } = {
  unchanged: true,
  changed: true,
  unavailable: true,
};
const AGGREGATE_INPUTS: StatusTable<AggregateInputsPage> = { ok: true, unavailable: true };

const acceptReadiness = (value: unknown): boolean => {
  if (!inUnion(READINESS)(value)) return false;
  const { status, maintenance } = value as { status: string; maintenance?: unknown };
  if (status === 'ready') return isMember(MAINTENANCE_STATES, maintenance);
  return status !== 'held' || maintenance === undefined || isMember(MAINTENANCE_STATES, maintenance);
};

const acceptSaveAggregate = (value: unknown): boolean => isMember(SAVE_AGGREGATE, value);

function isCollectionPage(value: unknown): value is CollectionPage<unknown> {
  if (!inUnion(COLLECTION_PAGE)(value)) return false;
  if ((value as { status: string }).status !== 'ok') return true;
  const page = value as { items?: unknown; nextCursor?: unknown; count?: unknown };
  return Array.isArray(page.items)
    && (page.nextCursor === null || typeof page.nextCursor === 'string')
    && Number.isSafeInteger(page.count);
}

function isAggregateInputsPage(value: unknown): value is AggregateInputsPage {
  if (!inUnion(AGGREGATE_INPUTS)(value)) return false;
  if ((value as { status: string }).status !== 'ok') return true;
  const page = value as { interviews?: unknown; nextCursor?: unknown; totalEligible?: unknown };
  return Array.isArray(page.interviews)
    && (page.nextCursor === null || typeof page.nextCursor === 'string')
    && Number.isSafeInteger(page.totalEligible);
}

const encoder = new TextEncoder();

function serializedBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

/**
 * Researcher AI counters salted and digested for the object, or null when a
 * key is not a researcher key: a `rate-limit:` participant key can never be
 * charged as a researcher budget, or the reverse (the digests of the two
 * prefixes never meet).
 */
async function researcherAiRpcCounters(
  salt: string,
  counters: ResearcherAiCounter[],
): Promise<ResearcherAiCounter[] | null> {
  if (!Array.isArray(counters) || counters.length === 0) return null;
  if (!counters.every((counter) => typeof counter?.key === 'string' && counter.key.startsWith(RESEARCHER_AI_KEY_PREFIX))) {
    return null;
  }
  return Promise.all(counters.map(async (counter) => ({
    key: await hmacSha256Hex(salt, counter.key),
    maximum: counter.maximum,
    windowSeconds: counter.windowSeconds,
  })));
}

/** 32 random bytes as unpadded base64url: always 43 characters. */
export function mintParticipantLinkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LINK_CODE_BYTES));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The scoped digest an analysis retry receipt is keyed by. */
export function analysisRequestKeyDigest(parts: {
  workspaceId: string;
  studyId: string;
  interviewId: string;
  rawIdempotencyKey: string;
}): Promise<string> {
  return sha256Hex([parts.workspaceId, parts.studyId, parts.interviewId, parts.rawIdempotencyKey].join('\u0000'));
}

export function analysisRequestFingerprint(expectedGeneration: number): Promise<string> {
  return sha256Hex(`analysis-retry:v2\u0000${expectedGeneration}`);
}

function isOutcome(value: unknown): value is { status: string } {
  return value !== null && typeof value === 'object' && typeof (value as { status?: unknown }).status === 'string';
}

type RpcCall = <T>(method: string, input: unknown, onFailure: T, accept: (value: unknown) => boolean) => Promise<T>;

function rpcCaller(config: DurableWorkspaceConfig): RpcCall {
  // A fresh stub per operation: a stub that has seen exceptions can be broken.
  function stub(): WorkspaceStub {
    const namespace = config.namespace as NamespaceLike;
    if (config.jurisdiction) {
      if (typeof namespace.jurisdiction !== 'function') throw new Error('Workspace namespace has no jurisdiction support');
      return namespace.jurisdiction(config.jurisdiction).getByName(config.workspaceId);
    }
    return namespace.getByName(config.workspaceId);
  }

  /**
   * `onFailure` answers a thrown RPC and any reply `accept` refuses. A refused
   * reply (version skew or a malformed object reply, not an outage) is logged
   * by operation name only; the reply itself is never logged.
   */
  return async function call<T>(method: string, input: unknown, onFailure: T, accept: (value: unknown) => boolean): Promise<T> {
    let result: unknown;
    try {
      // Invoke as a member call: on an RPC stub, `fn.call(...)` would itself
      // be sent as a remote method named "call".
      const target = stub();
      result = input === undefined ? await target[method]() : await target[method](input);
    } catch {
      return onFailure;
    }
    if (accept(result)) return result as T;
    logRequestEvent({ event: 'workspace.store', operation: method, reason: 'unknown-outcome' });
    return onFailure;
  };
}

export function createDurableWorkspaceStore(config: DurableWorkspaceConfig): WorkspaceStorePort {
  const call = rpcCaller(config);

  const unavailable = { status: 'unavailable' } as const;
  const ambiguous = { status: 'ambiguous' } as const;
  const explorationOutcome = (statuses: string[], withAnswer: string[] = [], identity?: { studyId: string; answerId?: string; requestFingerprint?: string }) => (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const result = value as Record<string, unknown>;
    return typeof result.status === 'string' && statuses.includes(result.status)
      && (!withAnswer.includes(result.status) || (isExplorationAnswer(result.answer)
        && (!identity || (result.answer.studyId === identity.studyId
          && (identity.answerId === undefined || result.answer.id === identity.answerId)
          && (identity.requestFingerprint === undefined || result.answer.requestFingerprint === identity.requestFingerprint)))));
  };

  // Assembled from keyset pages so only the route maximum and the Worker
  // byte ceiling limit a collection, never one RPC response's size. Each
  // page re-counts the scope; the assembled total is checked against the
  // maximum as well. A page never asks for more stored bytes than the
  // ceiling has left, so a refusal holds at most one row past it.
  async function listPaged<T>(
    method: string,
    input: { maximum: number; view?: StudyListView },
    pageBytes: number,
    ceiling: number,
  ): Promise<CollectionLoadResult<T>> {
    const items: T[] = [];
    let cursor: string | null = null;
    let bytes = 0;
    // Every non-final page carries at least one row, which bounds the loop.
    for (let pages = 0; pages <= input.maximum + 1; pages += 1) {
      const maxPageBytes = Math.max(1, Math.min(pageBytes, ceiling - bytes));
      const page: CollectionPage<T> = await call<CollectionPage<T>>(
        method,
        { ...input, page: { cursor, maxPageBytes } },
        unavailable,
        isCollectionPage,
      );
      if (page.status !== 'ok') return page;
      for (const item of page.items) {
        bytes += serializedBytes(item);
        if (bytes > ceiling) return { status: 'too-large', count: page.count, maximum: input.maximum };
        items.push(item);
      }
      if (items.length > input.maximum) return { status: 'too-large', count: items.length, maximum: input.maximum };
      if (page.nextCursor === null) return { status: 'ok', items };
      if (page.nextCursor === cursor) return unavailable;
      cursor = page.nextCursor;
    }
    return unavailable;
  }

  async function consentInput(input: ConsentBinding & { now: number }) {
    return {
      participantSessionId: input.participantSessionId,
      studyId: input.studyId,
      studyRevision: input.studyRevision,
      consentHash: await sha256Hex(input.consentText),
      now: input.now,
    };
  }

  const store: WorkspaceStorePort = {
    projects: {
      list: () => call<Awaited<ReturnType<ProjectsStorePort['list']>>>('v5ListProjects', undefined, unavailable, value => isProjectOutcome(value, 'list', undefined)),
      read: (input) => call<Awaited<ReturnType<ProjectsStorePort['read']>>>('readProject', input, unavailable, value => isProjectOutcome(value, 'read', input)),
      create: (input) => call<Awaited<ReturnType<ProjectsStorePort['create']>>>('v5CreateProject', input, ambiguous, value => isProjectOutcome(value, 'create', input)),
      rename: (input) => call<Awaited<ReturnType<ProjectsStorePort['rename']>>>('v5RenameProject', input, ambiguous, value => isProjectOutcome(value, 'rename', input)),
      delete: (input) => call<Awaited<ReturnType<ProjectsStorePort['delete']>>>('v5DeleteProject', input, ambiguous, value => isProjectOutcome(value, 'delete', input)),
      assignStudy: (input) => call<Awaited<ReturnType<ProjectsStorePort['assignStudy']>>>('assignStudyProject', input, ambiguous, value => isProjectOutcome(value, 'assignStudy', input)),
    },

    readiness: () => call<StoreReadiness>('readiness', undefined, unavailable, acceptReadiness),

    getStudy: (studyId: string) => call<StudyLoadResult>('getStudy', { studyId }, unavailable, inUnion(STUDY_LOAD)),

    listStudies: <V extends StudyListView>(maximum: number, { view }: { view: V }) =>
      listPaged<StudyListEntry<V>>('v5ListStudies', { maximum, view }, LIST_STUDIES_PAGE_BYTES, MAX_LIST_STUDIES_BYTES),

    createStudy: (input: CreateStudyInput) =>
      call<CreateStudyOutcome>('createStudy', input, ambiguous, inUnion(CREATE_STUDY)),

    replaceStudyConfig: (input) =>
      call<StudyMutationOutcome>('replaceStudyConfig', input, ambiguous, inUnion(STUDY_MUTATION)),

    setStudyLinksEnabled: (input) =>
      call<StudyMutationOutcome>('setStudyLinksEnabled', input, ambiguous, inUnion(STUDY_MUTATION)),

    deleteStudy: (input) =>
      call<DeleteStudyOutcome>(
        'v5DeleteStudy',
        input,
        {
          status: 'ambiguous',
          success: false,
          error: 'Failed to delete study',
          reason: 'ambiguous',
        },
        inUnion(DELETE_STUDY),
      ),

    async createParticipantLink(input: CreateLinkInput): Promise<CreateLinkOutcome> {
      // One retry with a fresh code on a (practically impossible) digest collision.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const code = mintParticipantLinkCode();
        let linkId: string;
        try {
          linkId = await sha256Hex(code);
        } catch {
          return unavailable;
        }
        const outcome = await call<{ status: string; link?: unknown } | typeof ambiguous>(
          'createParticipantLink',
          {
            linkId,
            studyId: input.studyId,
            expiresAt: input.expiresAt,
            now: input.now,
          },
          ambiguous,
          inUnion(CREATE_LINK_REPLY),
        );
        if (outcome.status === 'id-collision') continue;
        if (outcome.status === 'created') {
          return { status: 'created', code, link: (outcome as Extract<CreateLinkOutcome, { status: 'created' }>).link };
        }
        return outcome as CreateLinkOutcome;
      }
      return unavailable;
    },

    async resolveParticipantLinkByCode(input: { code: string; now: number; purpose: 'exchange' }): Promise<LinkLoadOutcome> {
      if (typeof input.code !== 'string' || !LINK_CODE.test(input.code)) return { status: 'not-found' };
      let linkId: string;
      try {
        linkId = await sha256Hex(input.code);
      } catch {
        return unavailable;
      }
      return call<LinkLoadOutcome>(
        'getParticipantLink',
        { linkId, now: input.now, purpose: 'exchange' },
        unavailable,
        inUnion(LINK_LOAD),
      );
    },

    async getParticipantLinkById(input: { linkId: string; now: number }): Promise<LinkLoadOutcome> {
      if (typeof input.linkId !== 'string' || !LINK_ID.test(input.linkId)) return { status: 'not-found' };
      return call<LinkLoadOutcome>(
        'getParticipantLink',
        { linkId: input.linkId, now: input.now, purpose: 'session' },
        unavailable,
        inUnion(LINK_LOAD),
      );
    },

    listParticipantLinks: (input) =>
      call<LinkListOutcome>('listParticipantLinks', input, unavailable, inUnion(LINK_LIST)),

    revokeParticipantLink: (input) =>
      call<LinkRevokeOutcome>('revokeParticipantLink', input, ambiguous, inUnion(LINK_REVOKE)),

    async recordConsent(input): Promise<RecordConsentOutcome> {
      try {
        return await call<RecordConsentOutcome>(
          'recordConsent',
          await consentInput(input),
          unavailable,
          inUnion(RECORD_CONSENT),
        );
      } catch {
        return unavailable;
      }
    },

    async verifyConsent(input): Promise<VerifyConsentOutcome> {
      try {
        return await call<VerifyConsentOutcome>(
          'verifyConsent',
          await consentInput(input),
          unavailable,
          inUnion(VERIFY_CONSENT),
        );
      } catch {
        return unavailable;
      }
    },

    async admitParticipantRequest(input: AdmissionInput): Promise<AdmissionOutcome> {
      try {
        const counters = await Promise.all(
          input.counters.map(async (counter) => ({
            key: await hmacSha256Hex(config.rateLimitSalt, counter.key),
            maximum: counter.maximum,
            windowSeconds: counter.windowSeconds,
          })),
        );
        return await call<AdmissionOutcome>(
          'admitParticipantRequest',
          { operation: input.operation, counters, now: input.now },
          unavailable,
          inUnion(ADMISSION),
        );
      } catch {
        return unavailable;
      }
    },

    async admitResearcherAiRequest(input: ResearcherAiAdmissionInput): Promise<AdmissionOutcome> {
      try {
        const counters = await researcherAiRpcCounters(config.rateLimitSalt, input.counters);
        if (!counters) return unavailable;
        return await call<AdmissionOutcome>(
          'admitResearcherAiRequest',
          { operation: input.operation, counters, now: input.now },
          unavailable,
          inUnion(ADMISSION),
        );
      } catch {
        return unavailable;
      }
    },

    async persistCompletedInterview(input: PersistCompletedInterviewInput): Promise<PersistCompletedInterviewOutcome> {
      try {
        const { consent, ...rest } = input;
        const rpcInput = {
          ...rest,
          consent: await consentInput({ ...consent, now: input.now }),
          initialJobId: crypto.randomUUID(),
        };
        // A reply outside the persist union may follow a commit: ambiguous, like a lost reply.
        return await call<PersistCompletedInterviewOutcome>('persistCompletedInterview', rpcInput, ambiguous, inUnion(PERSIST));
      } catch {
        return unavailable;
      }
    },

    getInterview: (interviewId: string) =>
      call<InterviewLoadResult>('getInterview', { interviewId }, unavailable, inUnion(INTERVIEW_LOAD)),

    listInterviews: (input: ListInterviewsInput) =>
      listPaged<StoredInterview>('v5ListInterviews', input, LIST_INTERVIEWS_PAGE_BYTES, MAX_LIST_INTERVIEWS_BYTES),

    getAggregate: (studyId: string) =>
      call<AggregateLoadResult>('getAggregate', { studyId }, unavailable, inUnion(AGGREGATE_LOAD)),

    saveAggregate: (aggregate: StoredAggregateSynthesis) =>
      call<SaveAggregateOutcome>('saveAggregate', { aggregate, now: Date.now() }, 'unavailable', acceptSaveAggregate),

    exploration: {
      lookup: (input) => call<E.ExplorationLookupOutcome>('lookupExploration', input, unavailable,
        explorationOutcome(['found', 'not-found', 'key-reuse', 'unavailable'], ['found'], input)),
      reserve: (input) => call<E.ExplorationReserveOutcome>('reserveExploration', input, unavailable,
        explorationOutcome(['created', 'replay', 'key-reuse', 'quota', 'study-not-found', 'revision-stale', 'held', 'unavailable'], ['created', 'replay'], input.answer)),
      get: (input) => call<E.ExplorationReadOutcome>('getExploration', input, unavailable,
        explorationOutcome(['found', 'not-found', 'unavailable'], ['found'], input)),
      list: (input) => call<E.ExplorationListOutcome>('listExplorations', input, unavailable, value => {
        if (!value || typeof value !== 'object') return false;
        const result = value as Record<string, unknown>;
        return result.status === 'unavailable' || result.status === 'too-large'
          || (result.status === 'ok' && Array.isArray(result.answers) && result.answers.length <= input.maximum
            && (input.pageSize === undefined || result.answers.length <= input.pageSize)
            && (result.nextCursor === undefined || result.nextCursor === null
              || (typeof result.nextCursor === 'string' && /^([0-9]{1,16}):([A-Za-z0-9_-]{1,120})$/.test(result.nextCursor)))
            && result.answers.every(answer => isExplorationAnswer(answer) && answer.studyId === input.studyId));
      }),
      complete: (input) => call<E.ExplorationWriteOutcome>('completeExploration', input, unavailable,
        explorationOutcome(['saved', 'study-not-found', 'not-found', 'conflict', 'held', 'unavailable'], ['saved'], input)),
      fail: (input) => call<E.ExplorationWriteOutcome>('failExploration', input, unavailable,
        explorationOutcome(['saved', 'study-not-found', 'not-found', 'conflict', 'held', 'unavailable'], ['saved'], input)),
    },

    followupDraft: {
      reserve: (input) =>
        call<E.ReserveFollowupDraftOutcome>('reserveFollowupDraft', input, unavailable, (value) => {
          if (!isOutcome(value)) return false;
          const record = value as Record<string, unknown>;
          if (record.status === 'replay') {
            return (
              typeof record.protocol === 'object' && record.protocol !== null
              && typeof record.suggestion === 'object' && record.suggestion !== null
              && typeof record.execution === 'object' && record.execution !== null
            );
          }
          return [
            'reserved',
            'in-progress',
            'recovery-required',
            'failed',
            'key-reuse',
            'study-not-found',
            'held',
            'unavailable',
          ].includes(value.status);
        }),
      settle: (input) =>
        call<E.SettleFollowupDraftOutcome>('settleFollowupDraft', input, unavailable, (value) =>
          isOutcome(value)
          && ['settled', 'held', 'unavailable'].includes(value.status),
        ),
    },

    seedSampleWorkspace: (input: SeedSampleInput) =>
      call<SeedSampleOutcome>('seedSampleWorkspace', input, unavailable, inUnion(SEED_SAMPLE)),

    clearSampleWorkspace: (input: ClearSampleInput) =>
      call<ClearSampleOutcome>('clearSampleWorkspace', { ...input, now: Date.now() }, ambiguous, inUnion(CLEAR_SAMPLE)),

    async acceptAnalysisRetry(input): Promise<AcceptAnalysisRetryOutcome> {
      try {
        const rpcInput: AcceptAnalysisRetryInput = {
          studyId: input.studyId,
          interviewId: input.interviewId,
          requestKeyDigest: await analysisRequestKeyDigest({
            workspaceId: config.workspaceId,
            studyId: input.studyId,
            interviewId: input.interviewId,
            rawIdempotencyKey: input.rawIdempotencyKey,
          }),
          requestFingerprint: await analysisRequestFingerprint(input.expectedGeneration),
          expectedGeneration: input.expectedGeneration,
          input: input.input,
          budget: await researcherAiRpcCounters(config.rateLimitSalt, input.budget) ?? undefined,
          now: input.now,
        };
        if (!rpcInput.budget) return unavailable;
        // An unknown allocation commit is reported as unavailable; the caller
        // replays the same key and body.
        return await call<AcceptAnalysisRetryOutcome>('acceptAnalysisRetry', rpcInput, unavailable, inUnion(ACCEPT_RETRY));
      } catch {
        return unavailable;
      }
    },

    readAnalysisStatus: (input) =>
      call<ReadAnalysisStatusOutcome>('readAnalysisStatus', input, unavailable, inUnion(ANALYSIS_STATUS)),

    beginExport: (input) => call<ExportBegin>('beginExport', input, unavailable, inUnion(EXPORT_BEGIN)),

    readExportPage: (input) => call<ExportPage>('readExportPage', input, unavailable, inUnion(EXPORT_PAGE)),

    async verifyExportSequence(input): Promise<'unchanged' | 'changed' | 'unavailable'> {
      const outcome = await call<{ status: 'unchanged' | 'changed' | 'unavailable' }>(
        'verifyExportSequence',
        input,
        unavailable,
        inUnion(EXPORT_SEQUENCE),
      );
      return outcome.status;
    },

    readAggregateInputs: (input) => call<AggregateInputsPage>(
      'readAggregateInputs',
      {
        studyId: input.studyId,
        studyRevision: input.studyRevision,
        cursor: input.cursor,
        pageSize: input.pageSize,
        maxPageBytes: input.maxPageBytes,
      },
      unavailable,
      isAggregateInputsPage,
    ),
  };
  return store;
}

// ---------- Researcher sign-in budget ----------

/**
 * The sign-in budget's client scope: an HMAC (keyed by RATE_LIMIT_SALT) of the
 * identity's subject (signInBudgetSubject: the IPv4 address, the IPv6 /64, or
 * the shared `unknown` or `subrequest` scope), domain-separated from
 * participant budget keys. Neither shared scope is an unlimited path.
 *
 * `login:v1` stays: the /64 subjects carry their own `address64:` tag, so no
 * v1 subject changed meaning. IPv4, `unknown` and `subrequest` windows open
 * before an upgrade still count after it, and the per-address IPv6 windows
 * they replace are never read again and expire within 15 minutes.
 */
export function loginClientKey(rateLimitSalt: string, identity: AdmissionIdentity | null): Promise<string> {
  return hmacSha256Hex(rateLimitSalt, `login:v1\u0000${signInBudgetSubject(identity)}`);
}

function isRetryAfter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Client for the WorkspaceStore sign-in budget RPCs. A thrown RPC, a hold or
 * an unexpected reply is `unavailable`: the route fails closed on admission.
 */
export function createDurableLoginBudget(config: DurableWorkspaceConfig): LoginAttemptBudgetPort {
  function stub(): WorkspaceStub {
    const namespace = config.namespace as NamespaceLike;
    if (config.jurisdiction) {
      if (typeof namespace.jurisdiction !== 'function') throw new Error('Workspace namespace has no jurisdiction support');
      return namespace.jurisdiction(config.jurisdiction).getByName(config.workspaceId);
    }
    return namespace.getByName(config.workspaceId);
  }

  async function invoke(method: 'admitLoginAttempt' | 'refundLoginAttempt', input: LoginBudgetInput): Promise<unknown> {
    const clientKey = await loginClientKey(config.rateLimitSalt, input.identity);
    // Member call, as in createDurableWorkspaceStore.
    return stub()[method]({ clientKey, now: input.now });
  }

  return {
    async admitLoginAttempt(input: LoginBudgetInput): Promise<LoginBudgetAdmitOutcome> {
      try {
        const outcome = await invoke('admitLoginAttempt', input);
        if (!isOutcome(outcome)) return { status: 'unavailable' };
        if (outcome.status === 'admitted') return { status: 'admitted' };
        if (outcome.status === 'limited') {
          const limited = outcome as { scope?: unknown; retryAfterSeconds?: unknown };
          if ((limited.scope === 'client' || limited.scope === 'global') && isRetryAfter(limited.retryAfterSeconds)) {
            return { status: 'limited', scope: limited.scope, retryAfterSeconds: limited.retryAfterSeconds };
          }
        }
        return { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async refundLoginAttempt(input: LoginBudgetInput): Promise<LoginBudgetRefundOutcome> {
      try {
        const outcome = await invoke('refundLoginAttempt', input);
        return isOutcome(outcome) && outcome.status === 'refunded' ? { status: 'refunded' } : { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },
  };
}

// ---------- 6.0 methods ----------

type SharedStatus = 'held' | 'unavailable' | 'invalid';
type ResearcherShared = SharedStatus | 'forbidden' | 'not-found';

/** A researcher reply's table: its own statuses, plus authorization's and the hold's. */
function researcherReplies<R extends { status: string }>(own: { readonly [S in Exclude<R['status'], ResearcherShared>]: true }): StatusTable<R> {
  return { ...own, held: true, unavailable: true, invalid: true, forbidden: true, 'not-found': true } as StatusTable<R>;
}

/** A participant, consumer or operator reply's table: its own statuses, plus the hold's. */
function openReplies<R extends { status: string }>(own: { readonly [S in Exclude<R['status'], SharedStatus>]: true }): StatusTable<R> {
  return { ...own, held: true, unavailable: true, invalid: true } as StatusTable<R>;
}

/** Each method's closed reply union, as the object gives it. */
export const METHOD_REPLIES: { readonly [N in MethodName]: StatusTable<MethodTypes[N]['reply']> } = {
  whoAmI: researcherReplies<Methods.WhoAmIReply>({ person: true, unknown: true }),
  setName: researcherReplies<Methods.SetNameReply>({ saved: true }),
  addMember: researcherReplies<Methods.AddMemberReply>({ added: true, 'already-member': true }),
  setRole: researcherReplies<Methods.SetRoleReply>({ saved: true, 'not-member': true, 'is-owner': true }),
  removeMember: researcherReplies<Methods.RemoveMemberReply>({ removed: true, 'is-owner': true, 'not-member': true }),
  transferOwnership: researcherReplies<Methods.TransferOwnershipReply>({ transferred: true, 'not-member': true }),
  leaveProject: researcherReplies<Methods.LeaveProjectReply>({ left: true, 'is-owner': true }),
  assignOwner: researcherReplies<Methods.AssignOwnerReply>({ assigned: true }),
  setInstallationOwner: researcherReplies<Methods.SetInstallationOwnerReply>({ saved: true, 'last-owner': true }),
  listInstallationOwners: researcherReplies<Methods.ListInstallationOwnersReply>({ owners: true }),
  readSampleStatus: researcherReplies<Methods.ReadSampleStatusReply>({ sample: true }),
  seedSampleStudy: researcherReplies<Methods.SeedSampleStudyReply>({ seeded: true, 'already-seeded': true }),
  clearSampleStudy: researcherReplies<Methods.ClearSampleStudyReply>({ cleared: true, 'has-participant-data': true }),
  bootstrapOwner: openReplies<Methods.BootstrapOwnerReply>({ created: true, 'already-bootstrapped': true }),
  listProjects: researcherReplies<Methods.ListProjectsReply>({ projects: true }),
  createProject: researcherReplies<Methods.CreateProjectReply>({ created: true }),
  renameProject: researcherReplies<Methods.RenameProjectReply>({ renamed: true }),
  deleteProject: researcherReplies<Methods.DeleteProjectReply>({ deleted: true, 'not-empty': true }),
  moveStudy: researcherReplies<Methods.MoveStudyReply>({ moved: true }),
  listMembers: researcherReplies<Methods.ListMembersReply>({ members: true }),
  listStudies: researcherReplies<Methods.ListStudiesReply>({ studies: true }),
  readStudy: researcherReplies<Methods.ReadStudyReply>({ found: true }),
  readRevision: researcherReplies<Methods.ReadRevisionReply>({ found: true }),
  listRevisions: researcherReplies<Methods.ListRevisionsReply>({ revisions: true }),
  saveRevision: researcherReplies<Methods.SaveRevisionReply>({ saved: true, stale: true, 'key-reused': true }),
  deleteStudy: researcherReplies<Methods.DeleteStudyReply>({ deleted: true }),
  setCollecting: researcherReplies<Methods.SetCollectingReply>({ set: true }),
  countInProgress: researcherReplies<Methods.CountInProgressReply>({ counted: true }),
  endInProgress: researcherReplies<Methods.EndInProgressReply>({ ended: true }),
  createLink: researcherReplies<Methods.CreateLinkReply>({ created: true, 'quota-exceeded': true }),
  listLinks: researcherReplies<Methods.ListLinksReply>({ links: true }),
  revokeLink: researcherReplies<Methods.RevokeLinkReply>({ revoked: true }),
  listInterviews: researcherReplies<Methods.ListInterviewsReply>({ interviews: true }),
  readInterview: researcherReplies<Methods.ReadInterviewReply>({ found: true }),
  searchInterviews: researcherReplies<Methods.SearchInterviewsReply>({ matches: true }),
  deleteInterview: researcherReplies<Methods.DeleteInterviewReply>({ deleted: true }),
  listReadings: researcherReplies<Methods.ListReadingsReply>({ readings: true }),
  listCrossCaseReadings: researcherReplies<Methods.ListCrossCaseReadingsReply>({ 'cross-case-readings': true }),
  requestReading: researcherReplies<Methods.RequestReadingReply>({ accepted: true, existing: true, 'state-changed': true, limited: true }),
  requestCrossCase: researcherReplies<Methods.RequestCrossCaseReply>({ accepted: true, existing: true, busy: true, empty: true, limited: true }),
  claimRun: openReplies<Methods.ClaimRunReply>({
    claimed: true, busy: true, stale: true, terminal: true, cancelled: true, 'not-found': true, corrupt: true,
  }),
  startRun: openReplies<Methods.StartRunReply>({ started: true, 'lease-expired': true, stale: true, corrupt: true }),
  settleRun: openReplies<Methods.SettleRunReply>({ written: true, 'too-large': true, 'lease-expired': true, stale: true, corrupt: true }),
  addCode: researcherReplies<Methods.AddCodeReply>({ added: true, exists: true }),
  addPassage: researcherReplies<Methods.AddPassageReply>({ added: true, 'bad-span': true }),
  setDecision: researcherReplies<Methods.SetDecisionReply>({ saved: true, conflict: true }),
  listMemos: researcherReplies<Methods.ListMemosReply>({ memos: true }),
  addMemo: researcherReplies<Methods.AddMemoReply>({ added: true, 'too-long': true }),
  editMemo: researcherReplies<Methods.EditMemoReply>({ saved: true, conflict: true, 'not-yours': true, 'too-long': true }),
  deleteMemo: researcherReplies<Methods.DeleteMemoReply>({ deleted: true, 'not-yours': true }),
  readExportStudy: researcherReplies<Methods.ReadExportStudyReply>({ found: true, changed: true }),
  readExportInterviews: researcherReplies<Methods.ReadExportInterviewsReply>({ page: true, changed: true }),
  enterLink: openReplies<Methods.EnterLinkReply>({ offered: true, 'not-found': true, expired: true, revoked: true, paused: true }),
  startSession: openReplies<Methods.StartSessionReply>({ started: true, 'already-started': true, paused: true, 'link-inactive': true, limited: true }),
  beginTurn: openReplies<Methods.BeginTurnReply>({
    recorded: true, failed: true, uncertain: true, replay: true, pending: true,
    'input-full': true, conflict: true, 'too-long': true, ended: true, limited: true, 'not-found': true,
  }),
  finishSession: openReplies<Methods.FinishSessionReply>({ finished: true, 'already-ended': true, 'not-found': true }),
  leaveSession: openReplies<Methods.LeaveSessionReply>({ deleted: true, 'already-ended': true, 'not-found': true }),
  sessionState: openReplies<Methods.SessionStateReply>({ open: true, ended: true, 'not-found': true }),
  admitTranscription: openReplies<Methods.AdmitTranscriptionReply>({ admitted: true, 'not-offered': true, limited: true, ended: true, 'not-found': true }),
};

/** The object's link-creation reply: the port's, with the link alone, plus the digest collision the client retries. */
type CreateLinkObjectReply =
  | Exclude<Methods.CreateLinkReply, { status: 'created' }>
  | { status: 'created'; link: ParticipantLink }
  | { status: 'id-collision' };
const CREATE_LINK_OBJECT_REPLY = researcherReplies<CreateLinkObjectReply>({
  created: true, 'quota-exceeded': true, 'id-collision': true,
});

/**
 * The 6.0 storage port over the workspace object. A lost write answers
 * `ambiguous`, a lost read `unavailable`; so does a reply outside the method's
 * table. The object never sees a link's code or a budget's raw key.
 */
export function createDurableWorkspaceMethods(config: DurableWorkspaceConfig): WorkspaceMethods {
  const call = rpcCaller(config);
  const unavailable = { status: 'unavailable' } as const;
  const ambiguous = { status: 'ambiguous' } as const;

  async function salted(budget: Methods.Budget): Promise<Methods.Budget> {
    return {
      counters: await Promise.all(budget.counters.map(async (counter) => ({
        ...counter,
        key: await hmacSha256Hex(config.rateLimitSalt, counter.key),
      }))),
    };
  }

  function acceptMethod<N extends MethodName>(method: N, input: MethodInput<N>): (value: unknown) => boolean {
    const base = inUnion(METHOD_REPLIES[method]);
    if (method !== 'listInterviews' && method !== 'listLinks') return base;
    const key = method === 'listInterviews' ? 'interviews' : 'links';
    const sentCursor = (input as { cursor?: unknown }).cursor;
    return (value: unknown): boolean => {
      if (!base(value)) return false;
      const record = value as Record<string, unknown>;
      if (record.status !== key) return true;
      const next = record.nextCursor;
      return Array.isArray(record[key])
        && (next === undefined || (typeof next === 'string' && next.length > 0 && next !== sentCursor));
    };
  }

  async function send<N extends MethodName>(method: N, input: MethodInput<N>): Promise<MethodReply<N>> {
    let sent: unknown = input;
    const budget = (input as { budget?: Methods.Budget }).budget;
    if (budget) {
      try {
        sent = { ...input, budget: await salted(budget) };
      } catch {
        return unavailable as MethodReply<N>;
      }
    }
    const lost = (METHOD_WRITES[method] ? ambiguous : unavailable) as MethodReply<N>;
    return call(method, sent, lost, acceptMethod(method, input));
  }

  const each = Object.fromEntries(
    (Object.keys(METHOD_WRITES) as MethodName[]).map((method) => [method, (input: never) => send(method, input)]),
  ) as unknown as WorkspaceMethods;

  return {
    ...each,

    async readExportStudy(input) {
      if (input.cursor !== undefined || input.verifyOnly === true) {
        return send('readExportStudy', input);
      }
      const first = await send('readExportStudy', { ...input, paged: true });
      if (first.status !== 'found' || first.nextCursor === undefined) {
        return first;
      }

      const revisions = [...first.revisions];
      const crossCase = [...first.crossCase];
      const decisions = [...first.decisions];
      const memos = [...first.memos];
      const explorations = [...first.explorations];
      let prevCursor = first.nextCursor;

      for (let step = 0; step < 512; step += 1) {
        const next = await send('readExportStudy', {
          actor: input.actor,
          studyId: input.studyId,
          expectedSnapshot: first.snapshot,
          paged: true,
          cursor: prevCursor,
        });
        if (next.status !== 'found') return next;
        revisions.push(...next.revisions);
        crossCase.push(...next.crossCase);
        decisions.push(...next.decisions);
        memos.push(...next.memos);
        explorations.push(...next.explorations);
        if (next.nextCursor === undefined) {
          const { nextCursor: _omitted, ...base } = first;
          return {
            ...base,
            revisions,
            crossCase,
            decisions,
            memos,
            explorations,
          };
        }
        const c = next.nextCursor;
        const advanced = (
          c.revisionAfter > prevCursor.revisionAfter
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset > prevCursor.crossCaseOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset > prevCursor.decisionOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset === prevCursor.decisionOffset && c.memoOffset > prevCursor.memoOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset === prevCursor.decisionOffset && c.memoOffset === prevCursor.memoOffset && c.explorationOffset > prevCursor.explorationOffset)
        );
        if (!advanced) return unavailable;
        prevCursor = c;
      }
      return unavailable;
    },

    async createLink(input) {
      // One retry with a fresh code on a (practically impossible) digest collision.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const code = mintParticipantLinkCode();
        let linkId: string;
        try {
          linkId = await sha256Hex(code);
        } catch {
          return unavailable;
        }
        const reply = await call<CreateLinkObjectReply | typeof ambiguous>(
          'createLink',
          { ...input, linkId },
          ambiguous,
          (value) => inUnion(CREATE_LINK_OBJECT_REPLY)(value)
            && ((value as { status: string }).status !== 'created' || (value as { link?: { id?: unknown } }).link?.id === linkId),
        );
        if (reply.status === 'id-collision') continue;
        if (reply.status === 'created') return { status: 'created', link: reply.link, code };
        return reply;
      }
      return unavailable;
    },

    async enterLink(input) {
      if (typeof input.code !== 'string' || !LINK_CODE.test(input.code)) return { status: 'not-found' };
      let linkId: string;
      try {
        linkId = await sha256Hex(input.code);
      } catch {
        return unavailable;
      }
      return call(
        'enterLink',
        { linkId, now: input.now, presentedSessions: input.presentedSessions },
        unavailable,
        inUnion(METHOD_REPLIES.enterLink),
      );
    },
  };
}
