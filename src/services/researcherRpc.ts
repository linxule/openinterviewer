// Browser client for `/api/rpc`, serving the 6.0 researcher ports.
//
// Each call sends `{ method, input }` without `actor`, `now` or `budget` (the
// route supplies them) and checks the reply against the method's closed status
// table. A network or unparseable failure on a write answers `ambiguous`
// because the commit may have happened; on a read it answers `unavailable`.

import type { InterviewsPort } from '@/components/interviews/port';
import { requestPracticeTurn, type RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { ProtocolPort } from '@/components/protocol/store';
import type { MeReply, ShellPort, SignedOut } from '@/components/shell/port';
import type { ResearcherPorts } from '@/components/shell/ports';
import type { StudiesPort } from '@/components/studies/port';
import type { CreateLinkReply, OverviewPort } from '@/components/study/port';
import { METHOD_REPLIES } from '@/lib/storage/durableObject';
import {
  METHOD_WRITES,
  type MethodInput,
  type MethodReply,
  type ResearcherRpcMethod,
} from '@/lib/storage/methods';

type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type BrowserRpcInput<M extends ResearcherRpcMethod> = Without<MethodInput<M>, 'actor' | 'now' | 'budget'>;

export type BrowserRpcReply<M extends ResearcherRpcMethod> =
  M extends 'whoAmI' ? MeReply
  : M extends 'createLink' ? CreateLinkReply | SignedOut
  : MethodReply<M> | SignedOut;

export interface ResearcherRpcOptions {
  endpoint?: string;
  fetchImpl?: typeof fetch;
  /** Called whenever `/api/rpc` reports that the researcher's sign-in ended. */
  onSignedOut?: () => void;
  requestTurn?: RequestPracticeTurn;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lostReply<M extends ResearcherRpcMethod>(method: M): Exclude<BrowserRpcReply<M>, SignedOut> {
  return (METHOD_WRITES[method] ? { status: 'ambiguous' } : { status: 'unavailable' }) as Exclude<BrowserRpcReply<M>, SignedOut>;
}

export interface ResearcherRpcClient {
  call<M extends ResearcherRpcMethod>(
    method: M,
    ...args: keyof BrowserRpcInput<M> extends never ? [input?: BrowserRpcInput<M>] : [input: BrowserRpcInput<M>]
  ): Promise<BrowserRpcReply<M>>;
  /** Builds a port object whose methods map `signed-out` to `unavailable` after notifying `onSignedOut`. */
  port<M extends Exclude<ResearcherRpcMethod, 'whoAmI' | 'createLink'>>(
    methods: readonly M[],
  ): { readonly [K in M]: (input: BrowserRpcInput<K>) => Promise<MethodReply<K>> };
}

export function createResearcherRpc(options: ResearcherRpcOptions = {}): ResearcherRpcClient {
  const endpoint = options.endpoint ?? '/api/rpc';
  const doFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  async function call<M extends ResearcherRpcMethod>(
    method: M,
    ...args: keyof BrowserRpcInput<M> extends never ? [input?: BrowserRpcInput<M>] : [input: BrowserRpcInput<M>]
  ): Promise<BrowserRpcReply<M>> {
    const input = (args[0] ?? {}) as Record<string, unknown>;
    let body: unknown;
    try {
      const response = await doFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, input }),
      });
      body = await response.json();
    } catch {
      return lostReply(method);
    }

    if (!isPlainObject(body)) return lostReply(method);
    if (body.code === 'DEPLOYMENT_NOT_READY') {
      return { status: 'unavailable' } as BrowserRpcReply<M>;
    }

    const { status } = body;
    if (status === 'signed-out') {
      options.onSignedOut?.();
      return { status: 'signed-out' } as BrowserRpcReply<M>;
    }
    if (status === 'held') {
      return { status: 'held', reason: 'maintenance' } as BrowserRpcReply<M>;
    }
    if (status === 'ambiguous' && METHOD_WRITES[method]) {
      return { status: 'ambiguous' } as BrowserRpcReply<M>;
    }
    if (typeof status !== 'string' || !Object.hasOwn(METHOD_REPLIES[method], status)) {
      return lostReply(method);
    }

    if (method === 'createLink' && status === 'created') {
      if (typeof body.url !== 'string' || body.url.length === 0 || !isPlainObject(body.link) || 'code' in body) {
        return { status: 'ambiguous' } as BrowserRpcReply<M>;
      }
      return { status: 'created', link: body.link, url: body.url } as unknown as BrowserRpcReply<M>;
    }

    if (method === 'whoAmI' && status === 'unknown') {
      if (typeof body.email !== 'string' || body.email.length === 0) {
        return { status: 'unavailable' } as BrowserRpcReply<M>;
      }
      return { status: 'unknown', email: body.email } as BrowserRpcReply<M>;
    }

    if ((method === 'listInterviews' || method === 'listLinks') && (status === 'interviews' || status === 'links')) {
      const key = method === 'listInterviews' ? 'interviews' : 'links';
      const next = body.nextCursor;
      if (
        !Array.isArray(body[key])
        || (next !== undefined && (typeof next !== 'string' || next.length === 0 || next === input.cursor))
      ) {
        return { status: 'unavailable' } as BrowserRpcReply<M>;
      }
    }

    return body as BrowserRpcReply<M>;
  }

  function withoutSignedOut<M extends Exclude<ResearcherRpcMethod, 'whoAmI' | 'createLink'>>(
    method: M,
  ): (input: BrowserRpcInput<M>) => Promise<MethodReply<M>> {
    return async (input) => {
      const reply = await (call as (m: M, i: BrowserRpcInput<M>) => Promise<MethodReply<M> | SignedOut>)(method, input);
      return reply.status === 'signed-out' ? ({ status: 'unavailable' } as MethodReply<M>) : reply;
    };
  }

  function port<M extends Exclude<ResearcherRpcMethod, 'whoAmI' | 'createLink'>>(methods: readonly M[]) {
    return Object.fromEntries(methods.map((method) => [method, withoutSignedOut(method)])) as {
      readonly [K in M]: (input: BrowserRpcInput<K>) => Promise<MethodReply<K>>;
    };
  }

  return { call, port };
}

const OVERVIEW_METHODS = [
  'countInProgress',
  'listInterviews',
  'listLinks',
  'setCollecting',
  'endInProgress',
  'revokeLink',
] as const;

const PROTOCOL_METHODS = ['saveRevision', 'readStudy', 'listRevisions', 'readRevision'] as const;

const INTERVIEW_METHODS = [
  'listInterviews',
  'searchInterviews',
  'readInterview',
  'deleteInterview',
  'listReadings',
  'requestReading',
  'addPassage',
  'addCode',
  'setDecision',
  'listMemos',
  'addMemo',
  'editMemo',
  'deleteMemo',
] as const;

export function createResearcherPorts(options: ResearcherRpcOptions = {}): ResearcherPorts {
  const rpc = createResearcherRpc(options);

  const shell: ShellPort = {
    whoAmI: () => rpc.call('whoAmI'),
    listProjects: () => rpc.call('listProjects'),
    readStudy: (input) => rpc.call('readStudy', input),
  };

  const studies: StudiesPort = {
    listProjects: () => rpc.call('listProjects'),
    listStudies: (input) => rpc.call('listStudies', input),
    createProject: (input) => rpc.call('createProject', input),
  };

  const overview: OverviewPort = {
    ...rpc.port(OVERVIEW_METHODS),
    async createLink(input) {
      const reply = await rpc.call('createLink', input);
      return reply.status === 'signed-out' ? { status: 'unavailable' } : reply;
    },
  };

  const protocol: ProtocolPort = rpc.port(PROTOCOL_METHODS);
  const interviews: InterviewsPort = rpc.port(INTERVIEW_METHODS);

  return {
    shell,
    studies,
    overview,
    protocol,
    interviews,
    requestTurn: options.requestTurn ?? requestPracticeTurn,
  };
}

export const liveResearcherPorts: ResearcherPorts = createResearcherPorts();
