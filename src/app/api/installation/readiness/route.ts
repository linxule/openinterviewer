// GET /api/installation/readiness — non-secret readiness and provider key
// availability for installation owners only.

export const dynamic = 'force-dynamic';

import {
  accessAuthFailureResponse,
  verifyResearcherAccessAssertion,
  type AccessResearcherAuthResult,
} from '@/lib/accessAuth';
import {
  getPublicConfig,
  workspaceReadinessError,
  type DeploymentConfigError,
} from '@/lib/deploymentConfig';
import { noStoreJson } from '@/lib/noStoreJson';
import type { PersonActor } from '@/lib/accessAuth';
import { RELEASE } from '@/lib/release';
import { currentWorkerInvocation } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import { resolveWorkspaceStore } from '@/lib/storage/resolve';
import { voiceTranscriptionAvailable } from '@/lib/transcription/workersAi';

const WORKSPACE_TIMEOUT_MS = 2_000;

async function resolveActor(request: Request): Promise<
  | { ok: true; actor: PersonActor }
  | { ok: false; response: Response }
> {
  const invocation = currentWorkerInvocation();
  if (process.env.NODE_ENV === 'development' && invocation === null) {
    const { verifyLoopbackDevResearcherAssertion } = await import('@/lib/accessDevJwks');
    const devResult = await verifyLoopbackDevResearcherAssertion(request);
    if (devResult?.status === 'authenticated') {
      return { ok: true, actor: devResult.actor };
    }
  }
  const verified: AccessResearcherAuthResult = await verifyResearcherAccessAssertion(
    request,
    invocation?.env,
  );
  if (verified.status !== 'authenticated') {
    return { ok: false, response: accessAuthFailureResponse(verified) };
  }
  return { ok: true, actor: verified.actor };
}

function presentKey(env: Readonly<Record<string, unknown>>, name: string): boolean {
  const raw = env[name];
  return typeof raw === 'string' && raw.trim() !== '';
}

async function checkWorkspaceError(): Promise<DeploymentConfigError | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const store = resolveWorkspaceStore();
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), WORKSPACE_TIMEOUT_MS);
    });
    return workspaceReadinessError(await Promise.race([store.readiness(), deadline]));
  } catch {
    return 'workspace_unavailable';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const auth = await resolveActor(request);
  if (!auth.ok) return auth.response;

  const invocation = currentWorkerInvocation();
  const env: Readonly<Record<string, unknown>> = invocation
    ? invocation.env
    : (process.env as Readonly<Record<string, unknown>>);

  const namespace = env.WORKSPACE_STORE;
  const workspaceId = typeof env.WORKSPACE_ID === 'string' ? env.WORKSPACE_ID : '';
  const jurisdictionRaw = typeof env.WORKSPACE_JURISDICTION === 'string' ? env.WORKSPACE_JURISDICTION : '';
  const jurisdiction = jurisdictionRaw === 'eu' || jurisdictionRaw === 'fedramp' ? jurisdictionRaw : '';
  const rateLimitSalt = typeof env.RATE_LIMIT_SALT === 'string' ? env.RATE_LIMIT_SALT : '';

  if (namespace && workspaceId) {
    const methods = createDurableWorkspaceMethods({
      namespace,
      workspaceId,
      jurisdiction,
      rateLimitSalt,
    });
    const me = await methods.whoAmI({ actor: auth.actor });
    if (me.status === 'held') {
      return noStoreJson({ error: 'Workspace is held.', code: 'WORKSPACE_HELD' }, 503);
    }
    if (me.status !== 'person' || !me.person.installationOwner) {
      return noStoreJson({ error: 'Installation owner access required.', code: 'FORBIDDEN' }, 403);
    }
  } else {
    return noStoreJson({ error: 'Workspace store is not configured.', code: 'NOT_CONFIGURED' }, 503);
  }

  const config = getPublicConfig(env as NodeJS.ProcessEnv);
  const storeError = config.ready ? await checkWorkspaceError() : null;
  const errors: DeploymentConfigError[] = storeError ? [...config.errors, storeError] : config.errors;

  return noStoreJson({
    status: 'readiness',
    release: RELEASE,
    ready: config.ready && !storeError,
    errors,
    providers: {
      anthropic: presentKey(env, 'ANTHROPIC_API_KEY'),
      gemini: presentKey(env, 'GEMINI_API_KEY'),
      openai: presentKey(env, 'OPENAI_API_KEY'),
      openrouter: presentKey(env, 'OPENROUTER_API_KEY'),
      voiceTranscription: voiceTranscriptionAvailable(),
    },
  });
}
