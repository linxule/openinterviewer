// Request authority: turns the researcher session cookie or the participant
// session cookie into the workspace store and provider keys a route may use.

import { cookies } from 'next/headers';
import { currentWorkerInvocation } from './runtime/workerInvocation';
import { resolveWorkspaceStore, WorkspaceStoreUnavailableError } from './storage/resolve';
import type { WorkspaceHoldReason, WorkspaceStorePort } from './storage/types';
import { verifySessionToken, verifyParticipantToken, SESSION_COOKIE_NAME } from './auth';
import { StoredStudy } from '@/types';
import type { AIProviderKeys } from './providers';
import { resolveProviderRoute, type ProviderRoute } from './providers/endpoint';
import { PROVIDER_KEY_NAMES } from './providerRegistry';
import { validateStudyConfig } from './studyConfigValidation';
import { logRequestFailure } from './requestLog';

export interface ResearcherContext {
  store: WorkspaceStorePort;

  geminiApiKey: string | null;
  anthropicApiKey: string | null;
  openaiApiKey: string | null;
  openrouterApiKey: string | null;

  // The provider route resolved from the Worker env, or null when it is
  // invalid (the provider factory then refuses; readiness reports the error).
  providerRoute: ProviderRoute | null;
}

// Provider credential projection lives in one place so a generation route
// cannot omit a provider by writing its own key literal.
export function providerKeysFromContext(
  context: Pick<
    ResearcherContext,
    'geminiApiKey' | 'anthropicApiKey' | 'openaiApiKey' | 'openrouterApiKey' | 'providerRoute'
  >
): AIProviderKeys {
  return {
    geminiApiKey: context.geminiApiKey,
    anthropicApiKey: context.anthropicApiKey,
    openaiApiKey: context.openaiApiKey,
    openrouterApiKey: context.openrouterApiKey,
    ...(context.providerRoute ? { route: context.providerRoute } : {}),
  };
}

// The workspace store and provider keys come from the current Worker
// invocation's env, never from a value copied from an earlier request. Throws
// WorkspaceStoreUnavailableError when bindings or workspace configuration are
// missing.
function workspaceContext(): ResearcherContext {
  const env = currentWorkerInvocation()?.env ?? {};
  const secret = (name: string): string | null => {
    const value = env[name];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const route = resolveProviderRoute(env);
  return {
    store: resolveWorkspaceStore(),
    geminiApiKey: secret(PROVIDER_KEY_NAMES.gemini),
    anthropicApiKey: secret(PROVIDER_KEY_NAMES.claude),
    openaiApiKey: secret(PROVIDER_KEY_NAMES.openai),
    openrouterApiKey: secret(PROVIDER_KEY_NAMES.openrouter),
    providerRoute: route.ok ? route.route : null,
  };
}

// ============================================
// Researcher routes
// ============================================

export interface RequestContextResult {
  authorized: boolean;
  context: ResearcherContext | null;
  error?: string;
  statusCode?: number;
  retryable?: boolean;
  reason?: string;
}

/** Whether a verified researcher session was issued within the last `maximumAgeSeconds`. */
export function hasRecentResearcherSession(
  session: { issuedAt?: number },
  maximumAgeSeconds: number
): boolean {
  if (typeof session.issuedAt !== 'number') return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  return session.issuedAt >= nowSeconds - maximumAgeSeconds
    && session.issuedAt <= nowSeconds + 60;
}

export async function getRequestContext(): Promise<RequestContextResult> {
  const cookieStore = await cookies();
  const authCookie = cookieStore.get(SESSION_COOKIE_NAME);

  if (!authCookie?.value) {
    return { authorized: false, context: null, error: 'Unauthorized' };
  }

  const session = await verifySessionToken(authCookie.value);
  if (!session.valid) {
    return { authorized: false, context: null, error: 'Session expired or invalid' };
  }

  try {
    return { authorized: true, context: workspaceContext() };
  } catch (err) {
    if (err instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure({ event: 'workspace.store', route: 'researcher-context', reason: 'binding-missing' }, err);
      return {
        authorized: true,
        context: null,
        error: 'Workspace storage is not configured for this deployment.',
        statusCode: 503,
        retryable: false,
        reason: 'not-configured',
      };
    }
    logRequestFailure({ event: 'route.failure', route: 'researcher-context' }, err);
    return {
      authorized: true,
      context: null,
      error: 'Researcher account storage is temporarily unavailable',
      statusCode: 503,
      retryable: true,
    };
  }
}

// ============================================
// Participant routes
// ============================================

export interface ParticipantContextResult {
  valid: boolean;
  context: ResearcherContext | null;
  studyId?: string;
  isAdmin?: boolean;
  error?: string;
  // Suggested HTTP status for the denial when !valid (503 = retryable, 403 = denied, 401 = auth)
  statusCode?: number;
  retryable?: boolean;
  // Set when a workspace hold refused the session's link check. Routes map it
  // through the held-workspace response; it never reaches a response body.
  holdReason?: WorkspaceHoldReason;
  study?: StoredStudy;
  linkId?: string;
  participantSessionId?: string;
  studyRevision?: number;
}

export function selectedStudyIdFromParticipantBody(
  body: Record<string, unknown>,
): string | undefined {
  if (typeof body.studyId === 'string' && body.studyId.length > 0) return body.studyId;
  const studyConfig = body.studyConfig;
  if (studyConfig && typeof studyConfig === 'object' && !Array.isArray(studyConfig)) {
    const id = (studyConfig as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) return id;
  }
  return undefined;
}

/**
 * Participant authority for a request: a participant session whose link,
 * study, revision and link status are re-read from the store, or a researcher
 * previewing `selectedStudyId`. Any doubt fails closed.
 */
export async function resolveParticipantOrPreviewContext(
  request: Request,
  options: { selectedStudyId?: string } = {},
): Promise<ParticipantContextResult> {
  const auth = await verifyParticipantToken(request);

  if (!auth.valid) {
    return { valid: false, context: null, error: auth.error };
  }

  if (auth.isAdmin) {
    const admin = await getRequestContext();
    if (!admin.authorized || !admin.context) {
      return { valid: false, context: null, error: admin.error || 'Invalid researcher session', statusCode: 401 };
    }
    return {
      valid: true,
      context: admin.context,
      isAdmin: true,
      studyId: options.selectedStudyId ?? auth.studyId,
    };
  }

  if (!auth.studyId) {
    return { valid: false, context: null, error: 'Participant link is missing its study.', statusCode: 401 };
  }

  if (!auth.linkId || !auth.sessionId) {
    return { valid: false, context: null, error: 'Participant session is missing link authority.', statusCode: 401 };
  }

  let context: ResearcherContext;
  try {
    context = workspaceContext();
  } catch (err) {
    if (err instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure({ event: 'workspace.store', route: 'participant-context', reason: 'binding-missing' }, err);
      return { valid: false, context: null, error: 'Unable to verify participant link.', statusCode: 503, retryable: true };
    }
    throw err;
  }
  const link = await context.store.getParticipantLinkById({ linkId: auth.linkId, now: Date.now() });
  if (link.status === 'held') {
    // A held workspace is not a storage blip: only maintenance clears on its
    // own, and the route answers with the held-workspace response.
    return {
      valid: false,
      context: null,
      error: 'Unable to verify participant link.',
      statusCode: 503,
      retryable: link.reason === 'maintenance',
      holdReason: link.reason,
    };
  }
  if (link.status === 'unavailable') {
    return { valid: false, context: null, error: 'Unable to verify participant link.', statusCode: 503, retryable: true };
  }
  if (
    link.status !== 'found'
    || link.link.studyId !== auth.studyId
    || link.link.studyRevision !== auth.studyRevision
  ) {
    return { valid: false, context: null, error: 'Participant link is no longer active.', statusCode: 403 };
  }

  try {
    const loaded = await context.store.getStudy(auth.studyId);
    if (loaded.status === 'unavailable') {
      return {
        valid: false,
        context: null,
        error: 'Unable to verify study status. Please try again later.',
        statusCode: 503,
        retryable: true,
      };
    }
    const study = loaded.status === 'found' ? loaded.study : null;
    if (!study) {
      return {
        valid: false,
        context: null,
        error: 'This study is no longer active.',
        statusCode: 403,
      };
    }
    const validatedStudy = validateStudyConfig(study.config);
    if (!validatedStudy.ok) {
      return {
        valid: false,
        context: null,
        error: 'This study must be reviewed and saved by the researcher before participant access can continue.',
        statusCode: 409,
      };
    }
    if (study.config.linksEnabled === false) {
      return {
        valid: false,
        context: null,
        error: 'Participant links have been disabled for this study.',
        statusCode: 403,
      };
    }
    if (study.revision !== auth.studyRevision) {
      return { valid: false, context: null, error: 'This study link was replaced after the study changed.', statusCode: 409 };
    }
    return {
      valid: true,
      context,
      studyId: auth.studyId,
      study: { ...study, config: validatedStudy.config },
      linkId: auth.linkId,
      participantSessionId: auth.sessionId,
      studyRevision: auth.studyRevision,
    };
  } catch (storeError) {
    logRequestFailure({ event: 'kv.unavailable' }, storeError);
    return {
      valid: false,
      context: null,
      error: 'Unable to verify study status. Please try again later.',
      statusCode: 503,
      retryable: true,
    };
  }
}
