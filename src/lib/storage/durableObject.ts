// WorkspaceStore client for the WorkspaceStore Durable Object. Portable
// module: it never imports Workers modules; it receives the namespace binding
// as an opaque structural value and uses only Web Crypto. Link codes and
// budget scope keys are digested here, so raw codes and client identities
// never reach storage.
//
// A thrown RPC is never success: reads map to `unavailable`, mutations to
// `ambiguous` where their union has it (the commit may have happened; callers
// replay with the same identity), otherwise `unavailable`. A reply whose status
// (or hold reason) is outside the operation's closed union is treated the same
// way: it is never passed through to a route.

import type {
  AdmissionOutcome,
  MaintenanceState,
  ParticipantLink,
  ResearcherAiAdmissionInput,
  ResearcherAiCounter,
  StoreReadiness,
  WorkspaceHoldReason,
  WorkspaceStorePort,
} from './types';
import { RESEARCHER_AI_KEY_PREFIX } from './types';
import { logRequestEvent } from '../requestLog';
import type * as E from '../exploration/types';
import { hasExplorationIdentity } from '../exploration/validation';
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
const LINK_CODE_BYTES = 32;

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

function isOutcome(value: unknown): value is { status: string } {
  return value !== null && typeof value === 'object' && typeof (value as { status?: unknown }).status === 'string';
}

/** A reply in the closed union; a `held` reply must also name a known hold reason. */
function inUnion(table: object): (value: unknown) => boolean {
  return (value) => {
    if (!isOutcome(value) || !isMember(table, value.status)) return false;
    return value.status !== 'held' || isMember(HOLD_REASONS, (value as { reason?: unknown }).reason);
  };
}

const READINESS: StatusTable<StoreReadiness> = { ready: true, unavailable: true, held: true };
const ADMISSION: StatusTable<AdmissionOutcome> = { admitted: true, limited: true, held: true, unavailable: true };

const acceptReadiness = (value: unknown): boolean => {
  if (!inUnion(READINESS)(value)) return false;
  const { status, maintenance } = value as { status: string; maintenance?: unknown };
  if (status === 'ready') return isMember(MAINTENANCE_STATES, maintenance);
  return status !== 'held' || maintenance === undefined || isMember(MAINTENANCE_STATES, maintenance);
};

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

type RpcCall = <T>(method: string, input: unknown, onFailure: T, accept: (value: unknown) => boolean) => Promise<T>;

function stubFor(config: DurableWorkspaceConfig): () => WorkspaceStub {
  // A fresh stub per operation: a stub that has seen exceptions can be broken.
  return function stub(): WorkspaceStub {
    const namespace = config.namespace as NamespaceLike;
    if (config.jurisdiction) {
      if (typeof namespace.jurisdiction !== 'function') throw new Error('Workspace namespace has no jurisdiction support');
      return namespace.jurisdiction(config.jurisdiction).getByName(config.workspaceId);
    }
    return namespace.getByName(config.workspaceId);
  };
}

function isMissingRpcMethod(error: unknown, method: string): boolean {
  if (!(error instanceof TypeError)) return false;
  const message = error.message;
  return (
    message.includes(`"${method}"`)
    || message.includes(`'${method}'`)
    || message.includes(`${method} is not a function`)
    || message.includes('does not implement the method')
  );
}

function rpcCaller(config: DurableWorkspaceConfig): RpcCall {
  const stub = stubFor(config);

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
  const explorationOutcome = (statuses: string[], withAnswer: string[], identity: { studyId: string; answerId?: string; requestFingerprint?: string }) => (value: unknown): boolean => {
    if (!isOutcome(value) || !statuses.includes(value.status)) return false;
    if (!withAnswer.includes(value.status)) return true;
    const answer = (value as Record<string, unknown>).answer;
    return hasExplorationIdentity(answer) && answer.studyId === identity.studyId
      && (identity.answerId === undefined || answer.id === identity.answerId)
      && (identity.requestFingerprint === undefined || answer.requestFingerprint === identity.requestFingerprint);
  };

  return {
    readiness: () => call<StoreReadiness>('readiness', undefined, unavailable, acceptReadiness),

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

    exploration: (actor) => ({
      lookup: (input) => call<E.ExplorationLookupOutcome>('lookupExploration', { actor, input }, unavailable,
        explorationOutcome(['found', 'not-found', 'key-reuse', 'forbidden', 'study-not-found', 'unavailable'], ['found'], input)),
      reserve: (input) => call<E.ExplorationReserveOutcome>(
        input.answer?.scope?.selection?.groups !== undefined ? 'reserveExplorationV8' : 'reserveExploration',
        { actor, input },
        unavailable,
        explorationOutcome(['created', 'replay', 'key-reuse', 'quota', 'study-not-found', 'forbidden', 'revision-stale', 'held', 'unavailable'], ['created', 'replay'], input.answer)),
      get: (input) => call<E.ExplorationReadOutcome>('getExploration', { actor, input }, unavailable,
        explorationOutcome(['found', 'not-found', 'forbidden', 'study-not-found', 'unavailable'], ['found'], input)),
      list: (input) => call<E.ExplorationListOutcome>('listExplorations', { actor, input }, unavailable, value => {
        if (!value || typeof value !== 'object') return false;
        const result = value as Record<string, unknown>;
        return result.status === 'unavailable' || result.status === 'too-large' || result.status === 'forbidden' || result.status === 'study-not-found'
          || (result.status === 'ok' && Array.isArray(result.answers) && result.answers.length <= input.maximum
            && (input.pageSize === undefined || result.answers.length <= input.pageSize)
            && (result.nextCursor === undefined || result.nextCursor === null
              || (typeof result.nextCursor === 'string' && /^([0-9]{1,16}):([A-Za-z0-9_-]{1,120})$/.test(result.nextCursor)))
            && result.answers.every(answer => hasExplorationIdentity(answer) && answer.studyId === input.studyId));
      }),
      complete: (input) => call<E.ExplorationWriteOutcome>('completeExploration', { actor, input }, unavailable,
        explorationOutcome(['saved', 'study-not-found', 'forbidden', 'not-found', 'conflict', 'held', 'unavailable'], ['saved'], input)),
      fail: (input) => call<E.ExplorationWriteOutcome>('failExploration', { actor, input }, unavailable,
        explorationOutcome(['saved', 'study-not-found', 'forbidden', 'not-found', 'conflict', 'held', 'unavailable'], ['saved'], input)),
    }),

    followupDraft: (actor) => ({
      reserve: (input) =>
        call<E.ReserveFollowupDraftOutcome>('reserveFollowupDraft', { actor, input }, unavailable, (value) => {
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
            'forbidden',
            'held',
            'unavailable',
          ].includes(value.status);
        }),
      settle: (input) =>
        call<E.SettleFollowupDraftOutcome>('settleFollowupDraft', { actor, input }, unavailable, (value) =>
          isOutcome(value)
          && ['settled', 'held', 'forbidden', 'study-not-found', 'unavailable'].includes(value.status),
        ),
    }),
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
  createStudy: researcherReplies<Methods.CreateStudyReply>({ created: true, stale: true, 'key-reused': true }),
  saveStudyFraming: researcherReplies<Methods.SaveStudyFramingReply>({ saved: true, stale: true, 'key-reused': true }),
  saveInterviewProtocol: researcherReplies<Methods.SaveInterviewProtocolReply>({ saved: true, stale: true, 'key-reused': true }),
  saveAnalysisProtocol: researcherReplies<Methods.SaveAnalysisProtocolReply>({ saved: true, stale: true, 'key-reused': true }),
  saveRevision: researcherReplies<Methods.SaveRevisionReply>({ saved: true, stale: true, 'key-reused': true }),
  putStudyStimulus: researcherReplies<Methods.PutStudyStimulusReply>({ stored: true, 'too-large': true }),
  readStudyStimulus: researcherReplies<Methods.ReadStudyStimulusReply>({ found: true }),
  deleteStudy: researcherReplies<Methods.DeleteStudyReply>({ deleted: true }),
  setCollecting: researcherReplies<Methods.SetCollectingReply>({ set: true }),
  countInProgress: researcherReplies<Methods.CountInProgressReply>({ counted: true }),
  endInProgress: researcherReplies<Methods.EndInProgressReply>({ ended: true }),
  createLink: researcherReplies<Methods.CreateLinkReply>({ created: true, 'quota-exceeded': true }),
  listLinks: researcherReplies<Methods.ListLinksReply>({ links: true }),
  revokeLink: researcherReplies<Methods.RevokeLinkReply>({ revoked: true }),
  listInterviews: researcherReplies<Methods.ListInterviewsReply>({ interviews: true }),
  readInterview: researcherReplies<Methods.ReadInterviewReply>({ found: true }),
  importInterview: researcherReplies<Methods.ImportInterviewReply>({ imported: true, 'key-reused': true }),
  searchInterviews: researcherReplies<Methods.SearchInterviewsReply>({ matches: true }),
  deleteInterview: researcherReplies<Methods.DeleteInterviewReply>({ deleted: true }),
  listReadings: researcherReplies<Methods.ListReadingsReply>({ readings: true }),
  listCrossCaseReadings: researcherReplies<Methods.ListCrossCaseReadingsReply>({ 'cross-case-readings': true }),
  requestReading: researcherReplies<Methods.RequestReadingReply>({ accepted: true, existing: true, 'state-changed': true, limited: true }),
  requestCrossCase: researcherReplies<Methods.RequestCrossCaseReply>({ accepted: true, existing: true, busy: true, empty: true, limited: true, 'unread-by-model': true }),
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
  readParticipantStimulus: openReplies<Methods.ReadParticipantStimulusReply>({ found: true, 'not-found': true }),
  admitTranscription: openReplies<Methods.AdmitTranscriptionReply>({ admitted: true, 'not-offered': true, limited: true, ended: true, 'not-found': true }),
  admitSpeech: openReplies<Methods.AdmitSpeechReply>({ admitted: true, 'not-offered': true, limited: true, ended: true, 'not-found': true }),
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
  const openStub = stubFor(config);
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

  async function tryRpc<N extends MethodName>(
    method: N,
    rpcMethod: string,
    input: MethodInput<N>,
  ): Promise<{ handled: true; reply: MethodReply<N> } | { handled: false }> {
    let sent: unknown = input;
    const budget = input !== null && typeof input === 'object' ? (input as { budget?: Methods.Budget }).budget : undefined;
    if (budget) {
      try {
        sent = { ...input, budget: await salted(budget) };
      } catch {
        return { handled: true, reply: unavailable as MethodReply<N> };
      }
    }
    const lost = (METHOD_WRITES[method] ? ambiguous : unavailable) as MethodReply<N>;
    let result: unknown;
    try {
      const target = openStub();
      if (typeof target[rpcMethod] !== 'function') return { handled: false };
      result = await target[rpcMethod](sent);
    } catch (error) {
      if (isMissingRpcMethod(error, rpcMethod)) return { handled: false };
      return { handled: true, reply: lost };
    }
    if (acceptMethod(method, input)(result)) return { handled: true, reply: result as MethodReply<N> };
    logRequestEvent({ event: 'workspace.store', operation: rpcMethod, reason: 'unknown-outcome' });
    return { handled: true, reply: lost };
  }

  async function sendV8<N extends MethodName>(method: N, rpcMethod: string, input: MethodInput<N>): Promise<MethodReply<N>> {
    const tried = await tryRpc(method, rpcMethod, input);
    return tried.handled ? tried.reply : (unavailable as MethodReply<N>);
  }

  const each = Object.fromEntries(
    (Object.keys(METHOD_WRITES) as MethodName[]).map((method) => [method, (input: never) => send(method, input)]),
  ) as unknown as WorkspaceMethods;

  return {
    ...each,

    async listRevisions(input) {
      const reply = await send('listRevisions', input);
      if (reply.status !== 'revisions') return reply;
      return {
        ...reply,
        revisions: reply.revisions.map((item) => {
          const { interviewChanged, consentChanged, ...rest } = item;
          return {
            ...rest,
            ...(typeof interviewChanged === 'boolean' ? { interviewChanged } : {}),
            ...(typeof consentChanged === 'boolean' ? { consentChanged } : {}),
          };
        }),
      };
    },

    createStudy: (input) => sendV8('createStudy', 'createStudy', input),
    saveStudyFraming: (input) => sendV8('saveStudyFraming', 'saveStudyFraming', input),

    async saveInterviewProtocol(input) {
      const v9 = await tryRpc('saveInterviewProtocol', 'saveInterviewProtocolV9', input);
      if (v9.handled) return v9.reply;
      const slice =
        input !== null
        && typeof input === 'object'
        && input.interview !== null
        && typeof input.interview === 'object'
          ? input.interview
          : null;
      const modelEffort =
        slice !== null && slice.model !== null && typeof slice.model === 'object'
          ? (slice.model as { effort?: unknown }).effort
          : undefined;
      const reasoning = slice?.conversationReasoning;
      const needsV9 =
        slice !== null
        && (
          (reasoning !== undefined && reasoning !== 'low' && reasoning !== 'medium')
          || (modelEffort !== undefined
            && (
              (modelEffort !== 'low' && modelEffort !== 'medium')
              || (reasoning !== undefined && modelEffort !== reasoning)
              || reasoning === undefined
            ))
        );
      if (needsV9) return unavailable;
      return sendV8('saveInterviewProtocol', 'saveInterviewProtocol', input);
    },

    async saveAnalysisProtocol(input) {
      const v9 = await tryRpc('saveAnalysisProtocol', 'saveAnalysisProtocolV9', input);
      if (v9.handled) return v9.reply;
      const models =
        input !== null
        && typeof input === 'object'
        && input.analysis !== null
        && typeof input.analysis === 'object'
        && input.analysis.models !== null
        && typeof input.analysis.models === 'object'
          ? (input.analysis.models as unknown as Record<string, { effort?: unknown }>)
          : null;
      const needsV9 =
        models !== null
        && (['reading', 'crossCase', 'explore'] as const).some(
          (job) => models[job]?.effort !== undefined && models[job]?.effort !== 'medium',
        );
      if (needsV9) return unavailable;
      return sendV8('saveAnalysisProtocol', 'saveAnalysisProtocol', input);
    },

    async listInterviews(input) {
      const reply = await send('listInterviews', input);
      if (reply.status !== 'interviews') return reply;
      return {
        ...reply,
        interviews: reply.interviews.map((item) => {
          const { readingStatus, ...rest } = item;
          return {
            ...rest,
            revision: item.revision ?? null,
            link: item.link ?? null,
            ...(readingStatus === 'ready' || readingStatus === 'running' || readingStatus === 'failed' || readingStatus === 'none'
              ? { readingStatus }
              : {}),
          };
        }),
      };
    },

    async listReadings(input) {
      const reply = await send('listReadings', input);
      if (reply.status !== 'readings') return reply;
      return {
        ...reply,
        readings: reply.readings.map((entry) => ({ ...entry, model: entry.model ?? undefined })),
      };
    },

    async importInterview(input) {
      const hasOffsets =
        Array.isArray(input?.turns)
        && input.turns.some((turn) => turn !== null && typeof turn === 'object' && turn.offsetMs !== undefined && turn.offsetMs !== null);
      return hasOffsets ? sendV8('importInterview', 'importInterviewV8', input) : send('importInterview', input);
    },

    async requestReading(input) {
      const v9 = await tryRpc('requestReading', 'requestReadingV9', input);
      if (v9.handled) return v9.reply;
      const model =
        input !== null && typeof input === 'object' && input.model !== null && typeof input.model === 'object'
          ? input.model
          : undefined;
      if (model?.effort !== undefined && model.effort !== 'medium') {
        return unavailable;
      }
      return input?.model !== undefined ? sendV8('requestReading', 'requestReadingV8', input) : send('requestReading', input);
    },

    async requestCrossCase(input) {
      const v9 = await tryRpc('requestCrossCase', 'requestCrossCaseV9', input);
      if (v9.handled) return v9.reply;
      const model =
        input !== null && typeof input === 'object' && input.model !== null && typeof input.model === 'object'
          ? input.model
          : undefined;
      const readingModel =
        input !== null && typeof input === 'object' && input.readingModel !== null && typeof input.readingModel === 'object'
          ? input.readingModel
          : undefined;
      if (
        (model?.effort !== undefined && model.effort !== 'medium')
        || (readingModel?.effort !== undefined && readingModel.effort !== 'medium')
      ) {
        return unavailable;
      }
      if (input?.groups !== undefined || input?.readingModel !== undefined || input?.model !== undefined) {
        return sendV8('requestCrossCase', 'requestCrossCaseV8', input);
      }
      return send('requestCrossCase', input);
    },

    async saveRevision(input) {
      const protocol =
        input !== null
        && typeof input === 'object'
        && input.protocol !== null
        && typeof input.protocol === 'object'
          ? input.protocol
          : null;
      // Deploy skew (New Worker -> Old DO): saves carrying non-legacy V9 thinking efforts
      // require `saveRevisionV9` (failing closed with `unavailable` when missing); saves
      // carrying 6.6 fields (`interviewerVoice !== 'off'`, `voice: 'provider'`, or HTML
      // `observeInteractions: true`) require at least `saveRevisionV8`. Newer writers are
      // always attempted first so a New DO can intentionally turn V9/V8 fields back off.
      const modelsRecord =
        protocol !== null && protocol.models !== null && typeof protocol.models === 'object'
          ? (protocol.models as unknown as Record<string, { effort?: unknown }>)
          : null;
      const interviewModelEffort = modelsRecord?.interview?.effort;
      const needsV9 =
        protocol !== null
        && (
          (protocol.conversationReasoning !== undefined
            && protocol.conversationReasoning !== 'low'
            && protocol.conversationReasoning !== 'medium')
          || (interviewModelEffort !== undefined
            && (
              interviewModelEffort !== protocol.conversationReasoning
              || (interviewModelEffort !== 'low' && interviewModelEffort !== 'medium')
            ))
          || (['reading', 'crossCase', 'explore'] as const).some(
            (job) => modelsRecord?.[job]?.effort !== undefined && modelsRecord?.[job]?.effort !== 'medium',
          )
        );
      const needsV8 =
        protocol !== null
        && (
          (protocol.interviewerVoice !== undefined && protocol.interviewerVoice !== 'off')
          || protocol.voice === 'provider'
          || (
            protocol.stimulus !== undefined
            && protocol.stimulus !== null
            && typeof protocol.stimulus === 'object'
            && protocol.stimulus.source !== undefined
            && protocol.stimulus.source !== null
            && typeof protocol.stimulus.source === 'object'
            && protocol.stimulus.source.kind === 'html'
            && protocol.stimulus.source.observeInteractions === true
          )
        );
      // Deploy skew (New Worker -> Old 6.3 DO): an older DO's `saveRevision` projected away
      // `protocol.stimulus` and committed `{ status: 'saved' }`. Routing non-null stimulus saves
      // through `saveRevisionV7` fails with a missing-method `TypeError` before the old DO runs.
      const hasStimulus =
        protocol !== null
        && protocol.stimulus !== undefined
        && protocol.stimulus !== null;

      const v9 = await tryRpc('saveRevision', 'saveRevisionV9', input);
      if (v9.handled) return v9.reply;
      if (needsV9) return unavailable;

      const v8 = await tryRpc('saveRevision', 'saveRevisionV8', input);
      if (v8.handled) return v8.reply;
      if (needsV8) return unavailable;

      if (hasStimulus) return sendV8('saveRevision', 'saveRevisionV7', input);
      return send('saveRevision', input);
    },

    admitTranscription: (input) => send('admitTranscription', { ...input, v8: true }),

    admitSpeech: (input) => send('admitSpeech', input),

    async readInterview(input) {
      const reply = await send('readInterview', input);
      if (reply.status !== 'found') return reply;
      const { readingStatus, ...interviewRest } = reply.interview;
      return {
        ...reply,
        interview: {
          ...interviewRest,
          revision: reply.interview.revision ?? null,
          link: reply.interview.link ?? null,
          ...(readingStatus === 'ready' || readingStatus === 'running' || readingStatus === 'failed' || readingStatus === 'none'
            ? { readingStatus }
            : {}),
        },
        people: Array.isArray(reply.people) ? reply.people : [],
      };
    },

    async readExportInterviews(input) {
      return send('readExportInterviews', { ...input, v7: true, v8: true });
    },

    async readExportStudy(input) {
      if (input.cursor !== undefined || input.verifyOnly === true) {
        return send('readExportStudy', { ...input, v7: true, v8: true });
      }
      const first = await send('readExportStudy', { ...input, paged: true, v7: true, v8: true });
      if (first.status !== 'found' || first.nextCursor === undefined) {
        return first;
      }

      const revisions = [...first.revisions];
      const crossCase = [...first.crossCase];
      const decisions = [...first.decisions];
      const memos = [...first.memos];
      const explorations = [...first.explorations];
      const stimuli = [...(first.stimuli ?? [])];
      let hasStimuliField = first.stimuli !== undefined;
      let prevCursor = first.nextCursor;

      for (let step = 0; step < 512; step += 1) {
        const next = await send('readExportStudy', {
          actor: input.actor,
          studyId: input.studyId,
          expectedSnapshot: first.snapshot,
          paged: true,
          v7: true,
          v8: true,
          cursor: prevCursor,
        });
        if (next.status !== 'found') return next;
        revisions.push(...next.revisions);
        crossCase.push(...next.crossCase);
        decisions.push(...next.decisions);
        memos.push(...next.memos);
        explorations.push(...next.explorations);
        if (next.stimuli !== undefined) {
          hasStimuliField = true;
          stimuli.push(...next.stimuli);
        }
        if (next.nextCursor === undefined) {
          const { nextCursor: _omitted, ...base } = first;
          return {
            ...base,
            revisions,
            crossCase,
            decisions,
            memos,
            explorations,
            ...(hasStimuliField ? { stimuli } : {}),
          };
        }
        const c = next.nextCursor;
        const prevStim = prevCursor.stimulusOffset ?? 0;
        const nextStim = c.stimulusOffset ?? 0;
        const advanced = (
          c.revisionAfter > prevCursor.revisionAfter
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset > prevCursor.crossCaseOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset > prevCursor.decisionOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset === prevCursor.decisionOffset && c.memoOffset > prevCursor.memoOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset === prevCursor.decisionOffset && c.memoOffset === prevCursor.memoOffset && c.explorationOffset > prevCursor.explorationOffset)
          || (c.revisionAfter === prevCursor.revisionAfter && c.crossCaseOffset === prevCursor.crossCaseOffset && c.decisionOffset === prevCursor.decisionOffset && c.memoOffset === prevCursor.memoOffset && c.explorationOffset === prevCursor.explorationOffset && nextStim > prevStim)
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
