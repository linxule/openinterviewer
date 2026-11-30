// Public deployment readiness. It exposes check booleans only and never
// configuration values, provider identifiers, URLs, prefixes, or secrets.
// It never writes, dispatches work or calls a provider.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getPublicConfig, workerBindingPresence, workspaceReadinessError } from '@/lib/deploymentConfig';
import { resolveWorkspaceStore } from '@/lib/storage/resolve';

const READINESS_TIMEOUT_MS = 2_000;

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('readiness timeout')), READINESS_TIMEOUT_MS);
    });
    return await Promise.race([work, deadline]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function workspaceStoreReady(): Promise<boolean> {
  try {
    return workspaceReadinessError(await withTimeout(resolveWorkspaceStore().readiness())) === null;
  } catch {
    return false;
  }
}

export async function GET() {
  const config = getPublicConfig();
  const configurationReady = config.ready;
  // Binding presence only: it does not prove the Queue is being consumed.
  const analysisQueue = workerBindingPresence().analysisQueue;
  const workspaceStore = configurationReady ? await workspaceStoreReady() : false;
  const ready = Boolean(configurationReady && workspaceStore && analysisQueue);
  return NextResponse.json(
    {
      ready,
      checks: { configuration: configurationReady, workspaceStore, analysisQueue },
    },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
