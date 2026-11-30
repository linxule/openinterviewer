// Builds the request's WorkspaceStorePort from the current Worker invocation.
// A missing binding or invalid workspace configuration is an error.

import { currentWorkerInvocation } from '../runtime/workerInvocation';
import { isValidWorkspaceId } from './analysisProtocol';
import { createDurableWorkspaceStore } from './durableObject';
import type { WorkspaceStorePort } from './types';

export class WorkspaceStoreUnavailableError extends Error {
  constructor(readonly reason: 'binding-missing' | 'invalid-workspace-config') {
    super(`Workspace store is not available: ${reason}`);
    this.name = 'WorkspaceStoreUnavailableError';
  }
}

type DurableSettings = {
  namespace: unknown;
  workspaceId: string;
  jurisdiction: '' | 'eu' | 'fedramp';
  rateLimitSalt: string;
};

/** Validated workspace settings from the current Worker invocation. */
export function durableWorkspaceSettings(): DurableSettings {
  const invocation = currentWorkerInvocation();
  if (!invocation) throw new WorkspaceStoreUnavailableError('binding-missing');
  const env = invocation.env;
  const namespace = env.WORKSPACE_STORE;
  if (!namespace || typeof namespace !== 'object') throw new WorkspaceStoreUnavailableError('binding-missing');
  const workspaceId = env.WORKSPACE_ID;
  const jurisdiction = env.WORKSPACE_JURISDICTION ?? '';
  const salt = env.RATE_LIMIT_SALT;
  if (
    !isValidWorkspaceId(workspaceId)
    || (jurisdiction !== '' && jurisdiction !== 'eu' && jurisdiction !== 'fedramp')
    || typeof salt !== 'string'
    || salt.length < 32
  ) {
    throw new WorkspaceStoreUnavailableError('invalid-workspace-config');
  }
  return { namespace, workspaceId, jurisdiction, rateLimitSalt: salt };
}

export function resolveWorkspaceStore(): WorkspaceStorePort {
  return createDurableWorkspaceStore(durableWorkspaceSettings());
}
