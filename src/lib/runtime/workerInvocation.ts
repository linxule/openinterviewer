// Per-invocation Worker context, readable from Next route code without
// importing any Workers module.
//
// cloudflare/worker.ts installs an accessor returning the AsyncLocalStorage
// store for the current fetch, queue or alarm invocation. Outside a Worker
// invocation (unit tests, build) it is absent and currentWorkerInvocation()
// returns null.

export type AdmissionIdentity =
  | { kind: 'address'; address: string }
  | { kind: 'unknown'; reason: 'missing' | 'invalid' }
  | { kind: 'subrequest' };

/** Structural view of the Worker env: bindings are opaque here. */
export type WorkerEnv = Readonly<Record<string, unknown>>;

export type WorkerInvocation = {
  env: WorkerEnv;
  identity: AdmissionIdentity | null;
  source: 'fetch' | 'queue' | 'alarm';
};

export const WORKER_INVOCATION_ACCESSOR = Symbol.for('openinterviewer.worker-invocation');

type AccessorGlobal = {
  [WORKER_INVOCATION_ACCESSOR]?: () => WorkerInvocation | null;
};

export function currentWorkerInvocation(): WorkerInvocation | null {
  const accessor = (globalThis as AccessorGlobal)[WORKER_INVOCATION_ACCESSOR];
  if (typeof accessor !== 'function') return null;
  try {
    return accessor() ?? null;
  } catch {
    return null;
  }
}

/** A binding from the current invocation, or null outside a Worker invocation. */
export function workerBinding(name: string): unknown {
  const invocation = currentWorkerInvocation();
  if (!invocation) return null;
  const value = invocation.env[name];
  return value === undefined ? null : value;
}
