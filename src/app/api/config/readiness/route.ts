// GET /api/config/readiness — public deployment readiness (always 200):
// the resolved AI transport (null while AI_TRANSPORT is unsupported), whether
// the configuration and the workspace are ready, and safe error identifiers.
// Never secret or URL values. It never writes, dispatches work or calls a
// provider.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getPublicConfig, workspaceReadinessError } from '@/lib/deploymentConfig';
import { resolveWorkspaceStore } from '@/lib/storage/resolve';

const WORKSPACE_READINESS_TIMEOUT_MS = 2_000;

async function workspaceError(): Promise<ReturnType<typeof workspaceReadinessError>> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const store = resolveWorkspaceStore();
    const deadline = new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), WORKSPACE_READINESS_TIMEOUT_MS);
    });
    return workspaceReadinessError(await Promise.race([store.readiness(), deadline]));
  } catch {
    return 'workspace_unavailable';
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function GET() {
  const config = getPublicConfig();
  const error = config.ready ? await workspaceError() : null;
  return NextResponse.json(
    {
      aiTransport: config.aiTransport,
      ready: config.ready && !error,
      errors: error ? [...config.errors, error] : config.errors,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
