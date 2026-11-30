// The RPC names route tests may script (tests/fixtures/workspaceRpc.ts) are
// exactly the WorkspaceStore object's public RPC methods, in both directions.
import type { DurableObject } from 'cloudflare:workers';
import type { WorkspaceStore } from '../../cloudflare/workspace/WorkspaceStore';
import type { WorkspaceRpc } from '../fixtures/workspaceRpc';

type StoreRpc = Exclude<keyof WorkspaceStore, keyof DurableObject>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export const workspaceRpcNamesMatchTheStore: Same<StoreRpc, WorkspaceRpc> = true;
