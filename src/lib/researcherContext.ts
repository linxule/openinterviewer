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
import { missingProviderCredential } from './providerAvailability';
import { logRequestFailure } from './requestLog';
import { STUDY_CHANGED_CODE } from './studyChanged';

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

/** A session refused because the study was edited after it began. */
export const STUDY_CHANGED = {
  error: 'This study was updated. Reopen your study link to start again.',
  statusCode: 409,
  code: STUDY_CHANGED_CODE,
} as const;

export interface ParticipantContextResult {
  valid: boolean;
  code?: typeof STUDY_CHANGED_CODE;
  /** Set when the study is paused or not runnable yet: the link is fine, the study is not open. */
  closed?: true;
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

  if (!auth.linkId || !auth.sessionId || auth.studyRevision === undefined) {
    return { valid: false, context: null, error: 'Participant session is missing link authority.', statusCode: 401 };
  }

  const context = participantWorkspace();
  if (!context.ok) return context.refusal;
  const link = await context.context.store.getParticipantLinkById({ linkId: auth.linkId, now: Date.now() });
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
  // Revocation still ends a session; expiry stops only new entrants (the exchange).
  if (link.status !== 'found' || link.link.studyId !== auth.studyId) {
    return { valid: false, context: null, error: 'Participant link is no longer active.', statusCode: 403 };
  }
  return participantStudyContext(context.context, {
    studyId: auth.studyId,
    linkId: auth.linkId,
    sessionId: auth.sessionId,
    studyRevision: auth.studyRevision,
  });
}

/**
 * The context of a participant session starting from a link the exchange
 * just resolved: the session joins the study's current revision, whatever
 * revision the link was created at.
 */
export async function participantEntryContext(
  link: { id: string; studyId: string },
  sessionId: string,
): Promise<ParticipantContextResult> {
  const context = participantWorkspace();
  if (!context.ok) return context.refusal;
  return participantStudyContext(context.context, { studyId: link.studyId, linkId: link.id, sessionId, studyRevision: null });
}

function participantWorkspace():
  | { ok: true; context: ResearcherContext }
  | { ok: false; refusal: ParticipantContextResult } {
  try {
    return { ok: true, context: workspaceContext() };
  } catch (err) {
    if (err instanceof WorkspaceStoreUnavailableError) {
      logRequestFailure({ event: 'workspace.store', route: 'participant-context', reason: 'binding-missing' }, err);
      return {
        ok: false,
        refusal: { valid: false, context: null, error: 'Unable to verify participant link.', statusCode: 503, retryable: true },
      };
    }
    throw err;
  }
}

function hasProviderCredential(context: ResearcherContext, study: StoredStudy): boolean {
  try {
    return missingProviderCredential(context, study.config) === null;
  } catch {
    return false;
  }
}

/**
 * The study checks every participant request passes: present, collecting,
 * runnable, and still at the revision the session joined (`null` at entry).
 */
async function participantStudyContext(
  context: ResearcherContext,
  identity: { studyId: string; linkId: string; sessionId: string; studyRevision: number | null },
): Promise<ParticipantContextResult> {
  try {
    const loaded = await context.store.getStudy(identity.studyId);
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
    if (study.config.linksEnabled === false) {
      return {
        valid: false,
        context: null,
        error: 'Participant links have been disabled for this study.',
        statusCode: 403,
        closed: true,
      };
    }
    // Nothing can run an interview without a provider, a model and that
    // provider's key, so no participant consents or spends budget first.
    if (!study.config.aiProvider || !study.config.aiModel || !hasProviderCredential(context, study)) {
      return { valid: false, context: null, error: 'This study is not available yet.', statusCode: 403, closed: true };
    }
    // The store keeps only the current configuration: a session never
    // continues under prompts or consent text it did not join.
    if (identity.studyRevision !== null && study.revision !== identity.studyRevision) {
      return { valid: false, context: null, ...STUDY_CHANGED };
    }
    return {
      valid: true,
      context,
      studyId: identity.studyId,
      study,
      linkId: identity.linkId,
      participantSessionId: identity.sessionId,
      studyRevision: study.revision,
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
