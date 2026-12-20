// The Worker runtime as route tests see it: a ready installation's environment,
// the Worker invocation route code reads, and a scripted WorkspaceStore object
// behind the WORKSPACE_STORE binding. Everything else (configuration,
// readiness gate, authentication, Durable Object client) is the real code. A
// test file keeps its own `vi.mock` calls; vitest hoists them per file.

import { vi } from 'vitest';
import {
  WORKER_INVOCATION_ACCESSOR,
  type AdmissionIdentity,
  type WorkerEnv,
  type WorkerInvocation,
} from '@/lib/runtime/workerInvocation';
import type { WorkspaceRpc } from './workspaceRpc';
import type { InterviewListItem, LinkListItem, MethodInput, MethodName, MethodTypes } from '@/lib/storage/methods';
import type { ParticipantLink } from '@/lib/storage/types';
import type { Actor, Person } from '@/lib/people/types';
import { RESEARCHER_ACTOR_VERIFIER, type ResearcherActorVerifier } from '@/lib/researcherActor';
import type { StudyRevision } from '@/lib/protocol/types';
import type { DecisionTarget, Memo, Passage, PassageChange, ResearcherDecision } from '@/lib/reading/types';
import { makeProtocol } from './protocol';

export type { WorkspaceRpc } from './workspaceRpc';

export const WORKSPACE_ID = 'ws_0123456789abcdef0123456789abcdef';
export const ORIGIN = 'https://openinterviewer.example.workers.dev';

/** Every value a ready installation needs, all synthetic; Gemini is the provider. */
export const CLOUDFLARE_ENV: Readonly<Record<string, string>> = {
  AI_PROVIDER: 'gemini',
  CF_AI_GATEWAY_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  CF_AI_GATEWAY_ID: 'oi-unit-test',
  CF_AI_GATEWAY_TOKEN: 'synthetic-ai-gateway-run-token-0123456789',
  APP_BASE_URL: ORIGIN,
  CF_ACCESS_TEAM_DOMAIN: 'study.cloudflareaccess.com',
  CF_ACCESS_AUD: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  CF_ACCESS_OPERATOR_AUD: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-0123456789abcd',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-0123456789abcdef',
  OPERATOR_TOKEN: 'synthetic-operator-token-0123456789abcdefg',
  GEMINI_API_KEY: 'synthetic-gemini-provider-key',
  WORKSPACE_ID,
  WORKSPACE_JURISDICTION: '',
  ANALYSIS_RECOVERY_EPOCH: 'ep_fedcba9876543210fedcba9876543210',
};

/** Overrides that make OpenAI the installation's only provider. */
export const OPENAI_PROVIDER = {
  AI_PROVIDER: 'openai',
  GEMINI_API_KEY: undefined,
  OPENAI_API_KEY: 'synthetic-openai-provider-key',
} as const;

/** CLOUDFLARE_ENV with single values replaced or added; `undefined` removes one. */
export function cloudflareEnv(overrides: Readonly<Record<string, string | undefined>> = {}): Record<string, string> {
  const env: Record<string, string> = { ...CLOUDFLARE_ENV };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/** `vi.stubEnv` for each value (`undefined` unsets it); `vi.unstubAllEnvs()` restores them. */
export function stubEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

type AccessorGlobal = { [WORKER_INVOCATION_ACCESSOR]?: () => WorkerInvocation | null };

/** Makes `env` and `identity` the current Worker invocation until `clearInvocation()`. */
export function installInvocation(env: WorkerEnv, identity: AdmissionIdentity | null): void {
  const invocation: WorkerInvocation = { env, identity };
  (globalThis as AccessorGlobal)[WORKER_INVOCATION_ACCESSOR] = () => invocation;
}

export function clearInvocation(): void {
  delete (globalThis as AccessorGlobal)[WORKER_INVOCATION_ACCESSOR];
}

export const analysisQueue = { send: async () => undefined, sendBatch: async () => undefined };

/** An RPC as the object received it; `input` is undefined for an RPC that takes none. */
export type RpcCall = { method: string; input: Record<string, unknown> };

/**
 * A scripted RPC. Declared as a method so a handler may name the narrower
 * input it reads.
 */
export type RpcHandler = { handle(input: Record<string, unknown>): unknown }['handle'];
export type RpcHandlers = { [Method in WorkspaceRpc]?: RpcHandler };

/**
 * The WorkspaceStore object as a script: every RPC is recorded in `calls`, then
 * answered by `handlers[method]`. An unscripted RPC throws, which the client
 * maps to unavailable or ambiguous. `namespace` is the WORKSPACE_STORE binding;
 * it serves only WORKSPACE_ID and records each jurisdiction it is asked for.
 */
export function scriptedWorkspace(options: { onCall?: (method: string) => void } = {}) {
  const calls: RpcCall[] = [];
  const handlers: RpcHandlers = {};
  const jurisdictions: string[] = [];

  const missingMethodFallbacks: Readonly<Partial<Record<WorkspaceRpc, ReadonlyArray<WorkspaceRpc>>>> = {
    saveRevisionV9: ['saveRevisionV8', 'saveRevisionV7', 'saveRevision'],
    saveRevisionV8: ['saveRevisionV7', 'saveRevision'],
    saveInterviewProtocolV9: ['saveInterviewProtocol'],
    saveAnalysisProtocolV9: ['saveAnalysisProtocol'],
    requestReadingV9: ['requestReadingV8', 'requestReading'],
    requestReadingV8: ['requestReading'],
    requestCrossCaseV9: ['requestCrossCaseV8', 'requestCrossCase'],
    requestCrossCaseV8: ['requestCrossCase'],
  };

  const stub = new Proxy({}, {
    get(_target, property) {
      if (typeof property !== 'string' || property === 'then') return undefined;
      const fallbacks = missingMethodFallbacks[property as WorkspaceRpc];
      if (fallbacks && !handlers[property as WorkspaceRpc] && fallbacks.some((legacy) => Boolean(handlers[legacy]))) {
        return async () => {
          throw new TypeError(`${property} is not a function`);
        };
      }
      return async (input?: Record<string, unknown>) => {
        calls.push({ method: property, input: input as Record<string, unknown> });
        options.onCall?.(property);
        const handler = handlers[property as WorkspaceRpc];
        if (!handler) throw new Error(`unscripted RPC ${property}`);
        return handler(input as Record<string, unknown>);
      };
    },
  });
  const selected = {
    idFromName: () => ({}),
    getByName(name: string) {
      if (name !== WORKSPACE_ID) throw new Error('unexpected workspace object');
      return stub;
    },
  };
  const namespace = {
    ...selected,
    jurisdiction(value: string) {
      jurisdictions.push(value);
      return selected;
    },
  };

  return {
    calls,
    handlers,
    jurisdictions,
    namespace,
    /** Forgets every recorded call and jurisdiction and scripts exactly `next`. */
    reset(next: RpcHandlers = {}): void {
      calls.length = 0;
      jurisdictions.length = 0;
      for (const method of Object.keys(handlers) as WorkspaceRpc[]) delete handlers[method];
      Object.assign(handlers, next);
    },
    methods: (): string[] => calls.map(call => call.method),
    inputs: (method: WorkspaceRpc): Array<Record<string, unknown>> =>
      calls.filter(call => call.method === method).map(call => call.input),
  };
}

export type ScriptedWorkspace = ReturnType<typeof scriptedWorkspace>;

// ---------- 6.0 methods: actors, typed scripts, attributed records ----------

export const ADA: PersonActor = { kind: 'person', email: 'ada@example.test' };
export const BEN: PersonActor = { kind: 'person', email: 'ben@example.test' };
export const OPERATOR: Actor = { kind: 'operator' };
type PersonActor = Extract<Actor, { kind: 'person' }>;

/** Attaches a scripted sign-in verifier onto a test Worker `env` for `/api/rpc` route tests. */
export function withActorVerifier(env: WorkerEnv, verifier: ResearcherActorVerifier): WorkerEnv {
  return { ...env, [RESEARCHER_ACTOR_VERIFIER]: verifier };
}

/** The person a scripted object resolves an actor to: the same id for the same email, every time. */
export function personFor(actor: PersonActor, overrides: Partial<Person> = {}): Person {
  const local = actor.email.split('@')[0];
  return { id: `person-${local}`, email: actor.email, name: local[0].toUpperCase() + local.slice(1), installationOwner: false, ...overrides };
}

type ScriptedMethodInput<M extends MethodName> =
  M extends 'createLink' ? MethodInput<'createLink'> & { linkId: string }
  : M extends 'enterLink' ? Omit<MethodInput<'enterLink'>, 'code'> & { linkId: string }
  : MethodInput<M>;

type ScriptedMethodReply<M extends MethodName> =
  M extends 'createLink'
    ? Exclude<MethodTypes['createLink']['reply'], { status: 'created' }>
      | { status: 'created'; link: ParticipantLink }
      | { status: 'id-collision' }
    : MethodTypes[M]['reply'];

/** Answers `method` with its own input and reply types; the client still checks the reply against its table. */
export function scriptMethod<M extends MethodName>(
  workspace: ScriptedWorkspace,
  method: M,
  handler: (input: ScriptedMethodInput<M>) => ScriptedMethodReply<M>,
): void {
  workspace.handlers[method] = handler as unknown as RpcHandler;
}

/** Scripts `listInterviews` or `listLinks` across continuation pages of `pageSize`. */
export function scriptPages<M extends 'listInterviews' | 'listLinks'>(
  workspace: ScriptedWorkspace,
  method: M,
  items: M extends 'listInterviews' ? InterviewListItem[] : LinkListItem[],
  pageSize: number,
): void {
  scriptMethod(workspace, method, (input) => {
    const start = input.cursor === undefined ? 0 : Number(input.cursor);
    if (!Number.isSafeInteger(start) || start < 0) return { status: 'invalid' } as ScriptedMethodReply<M>;
    const slice = items.slice(start, start + pageSize);
    const next = start + pageSize < items.length ? String(start + pageSize) : undefined;
    return (method === 'listInterviews'
      ? { status: 'interviews', interviews: slice, ...(next ? { nextCursor: next } : {}) }
      : { status: 'links', links: slice, ...(next ? { nextCursor: next } : {}) }) as ScriptedMethodReply<M>;
  });
}

export function revisionBy(actor: PersonActor, overrides: Partial<StudyRevision> = {}): StudyRevision {
  return { studyId: 'study-1', revision: 1, createdAt: 1_790_000_000_000, createdBy: { by: personFor(actor).id }, protocol: makeProtocol(), ...overrides };
}

export function memoBy(actor: PersonActor, overrides: Partial<Memo> = {}): Memo {
  return {
    id: 'memo-1', studyId: 'study-1', target: { kind: 'study' }, by: personFor(actor).id,
    at: 1_790_000_000_000, editedAt: null, text: 'A synthetic memo.', ...overrides,
  };
}

export function personPassageBy(
  actor: PersonActor,
  overrides: Partial<Omit<Extract<Passage, { source: 'person' }>, 'source' | 'by'>> = {},
): Extract<Passage, { source: 'person' }> {
  return {
    id: 'passage-1', interviewId: 'interview-1', text: 'synthetic words', source: 'person', by: personFor(actor).id,
    span: { turn: 1, start: 0, end: 15 }, code: null, ...overrides,
  };
}

export function decisionBy(
  actor: PersonActor,
  target: Extract<DecisionTarget, { kind: 'passage' }>,
  change: PassageChange | null,
  overrides: { version?: number; at?: number } = {},
): ResearcherDecision {
  return { version: 1, at: 1_790_000_000_000, ...overrides, by: personFor(actor).id, target, change };
}
