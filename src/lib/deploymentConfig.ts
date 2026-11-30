// Server-only deployment configuration and readiness validation.
// Never import this module from client components. The public view exposes
// booleans and stable error identifiers only — never secret or URL values.

import { isLocalAppHost, parseAppBaseUrl } from './appBaseUrl';
import { resolveAITransport, type AITransport } from './aiTransport';
import { workerBinding } from './runtime/workerInvocation';
import { isValidRecoveryEpoch, isValidWorkspaceId } from './storage/analysisProtocol';
import { loginBodyBytes, MAX_CLOUDFLARE_LOGIN_BODY_BYTES } from './loginBody';
import { providerRouteErrors } from './providers/endpoint';
import type { StoreReadiness } from './storage/types';

export const MIN_SECRET_LENGTH = 32;

export type DeploymentConfigError =
  | 'missing_app_base_url'
  | 'invalid_app_base_url'
  | 'insecure_app_base_url'
  | 'missing_session_secret'
  | 'weak_session_secret'
  | 'missing_participant_token_secret'
  | 'weak_participant_token_secret'
  | 'missing_rate_limit_salt'
  | 'weak_rate_limit_salt'
  | 'secrets_not_independent'
  | 'missing_admin_password'
  | 'weak_admin_password'
  | 'admin_password_too_long'
  | 'missing_ai_provider_key'
  | 'invalid_ai_provider'
  | 'invalid_ai_transport'
  | 'missing_workspace_store_binding'
  | 'missing_analysis_queue_binding'
  | 'invalid_workspace_id'
  | 'invalid_workspace_jurisdiction'
  | 'invalid_analysis_recovery_epoch'
  | 'invalid_workspace_bootstrap'
  | 'weak_operator_token'
  | 'placeholder_secret'
  | 'provider_sdk_env_override'
  | 'invalid_cf_ai_gateway_account_id'
  | 'invalid_cf_ai_gateway_id'
  | 'missing_cf_ai_gateway_token'
  | 'weak_cf_ai_gateway_token'
  | 'cf_ai_gateway_config_without_transport'
  | WorkspaceReadinessError;

/** What the workspace store's readiness check can report. */
export type WorkspaceReadinessError =
  | 'workspace_unavailable'
  | 'workspace_uninitialized'
  | 'workspace_unconfigured'
  | 'workspace_schema_unsupported'
  | 'workspace_identity_mismatch'
  | 'workspace_recovery_epoch_mismatch'
  | 'workspace_maintenance';

export type PublicConfigView = {
  aiTransport: AITransport | null;
  ready: boolean;
  errors: DeploymentConfigError[];
};

/**
 * Presence of the Worker bindings in the current invocation. Bindings never
 * appear in process.env; callers pass what the invocation holds. Presence
 * does not prove that the Queue is being consumed.
 */
export type WorkerBindingPresence = {
  workspaceStore: boolean;
  analysisQueue: boolean;
};

type ConfigEnv = NodeJS.ProcessEnv;

// Same template-value pattern as scripts/check-setup.mjs.
const SECRET_PLACEHOLDERS = /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ]|example|todo|secret$)/i;

const PROVIDER_KEY_NAMES = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
} as const;

function hasMethod(value: unknown, name: string): boolean {
  return typeof value === 'object'
    && value !== null
    && typeof (value as Record<string, unknown>)[name] === 'function';
}

/** Binding presence for the current Worker invocation; all false outside one. */
export function workerBindingPresence(): WorkerBindingPresence {
  return {
    workspaceStore: hasMethod(workerBinding('WORKSPACE_STORE'), 'idFromName'),
    analysisQueue: hasMethod(workerBinding('ANALYSIS_QUEUE'), 'send'),
  };
}

function present(value: string | undefined): string {
  return value?.trim() ?? '';
}

function pushSecretErrors(
  errors: DeploymentConfigError[],
  value: string,
  missing: DeploymentConfigError,
  weak: DeploymentConfigError
): string | null {
  if (!value) {
    errors.push(missing);
    return null;
  }
  if (value.length < MIN_SECRET_LENGTH) {
    errors.push(weak);
    return null;
  }
  return value;
}

function validateAppBaseUrl(env: ConfigEnv, errors: DeploymentConfigError[]): void {
  const raw = present(env.APP_BASE_URL);
  if (!raw) {
    errors.push('missing_app_base_url');
    return;
  }

  const url = parseAppBaseUrl(raw);
  if (!url) {
    errors.push('invalid_app_base_url');
    return;
  }

  if (url.protocol !== 'https:' || isLocalAppHost(url.hostname)) {
    errors.push('insecure_app_base_url');
  }
}

/**
 * The installation contract: secrets, provider keys and route, workspace
 * identity and bindings. getPublicConfig resolves the transport value first.
 */
export function validateDeploymentConfig(
  env: ConfigEnv,
  bindings: WorkerBindingPresence,
): DeploymentConfigError[] {
  const errors: DeploymentConfigError[] = [];
  let placeholder = false;
  const isPlaceholder = (value: string): boolean => {
    if (!value || !SECRET_PLACEHOLDERS.test(value)) return false;
    placeholder = true;
    return true;
  };

  validateAppBaseUrl(env, errors);

  const rawAdminPassword = present(env.ADMIN_PASSWORD);
  const adminPassword = isPlaceholder(rawAdminPassword) ? '' : rawAdminPassword;
  if (!rawAdminPassword) errors.push('missing_admin_password');
  else if (adminPassword && adminPassword.length < 16) errors.push('weak_admin_password');
  // Sign-in compares the binding exactly as stored and reads at most a 1 KiB
  // body, so a longer password could never be sent.
  else if (adminPassword && loginBodyBytes(env.ADMIN_PASSWORD ?? '') > MAX_CLOUDFLARE_LOGIN_BODY_BYTES) {
    errors.push('admin_password_too_long');
  }

  const pushChecked = (
    name: 'SESSION_SECRET' | 'PARTICIPANT_TOKEN_SECRET' | 'RATE_LIMIT_SALT',
    missing: DeploymentConfigError,
    weak: DeploymentConfigError,
  ): string | null => {
    const raw = present(env[name]);
    if (isPlaceholder(raw)) return null;
    return pushSecretErrors(errors, raw, missing, weak);
  };
  const sessionSecret = pushChecked('SESSION_SECRET', 'missing_session_secret', 'weak_session_secret');
  const participantSecret = pushChecked(
    'PARTICIPANT_TOKEN_SECRET',
    'missing_participant_token_secret',
    'weak_participant_token_secret',
  );
  const rateLimitSalt = pushChecked('RATE_LIMIT_SALT', 'missing_rate_limit_salt', 'weak_rate_limit_salt');
  // Optional here: operator routes refuse without it, but its absence does not
  // make the deployment unready. A configured token is held to the secret rules.
  const rawOperatorToken = present(env.OPERATOR_TOKEN);
  let operatorToken: string | null = null;
  if (rawOperatorToken && !isPlaceholder(rawOperatorToken)) {
    if (rawOperatorToken.length < MIN_SECRET_LENGTH) errors.push('weak_operator_token');
    else operatorToken = rawOperatorToken;
  }
  // The AI Gateway Run token is held to the placeholder rule and must
  // differ from every other secret and every provider key. It may stay bound
  // on direct transport, where it is never sent.
  const rawGatewayToken = present(env.CF_AI_GATEWAY_TOKEN);
  const gatewayToken = rawGatewayToken && !isPlaceholder(rawGatewayToken) ? rawGatewayToken : null;
  const independent = [adminPassword || null, sessionSecret, participantSecret, rateLimitSalt, operatorToken, gatewayToken]
    .filter((value): value is string => !!value);
  if (independent.length >= 2 && new Set(independent).size !== independent.length) {
    errors.push('secrets_not_independent');
  }

  // AI_PROVIDER names the default provider, whose key is required. Any of
  // the four keys may be bound besides it; each bound key is held to the
  // same placeholder rule.
  const provider = present(env.AI_PROVIDER) || 'gemini';
  if (!Object.prototype.hasOwnProperty.call(PROVIDER_KEY_NAMES, provider)) {
    errors.push('invalid_ai_provider');
  } else if (!present(env[PROVIDER_KEY_NAMES[provider as keyof typeof PROVIDER_KEY_NAMES]])) {
    errors.push('missing_ai_provider_key');
  }
  for (const name of Object.values(PROVIDER_KEY_NAMES)) {
    const key = present(env[name]);
    if (key) isPlaceholder(key);
    if (key && gatewayToken && key === gatewayToken && !errors.includes('secrets_not_independent')) {
      errors.push('secrets_not_independent');
    }
  }
  // Adapters get explicit endpoints; an SDK override variable (base URL, auth
  // token, custom headers, logging, Vertex selection) is refused rather than
  // trusted to be ignored. The route resolver also owns the gateway
  // identifiers and token shape, so readiness, the fetch path and the Queue
  // consumer agree. getPublicConfig reports the transport value itself.
  for (const error of providerRouteErrors(env)) {
    if (error !== 'invalid_ai_transport') errors.push(error);
  }

  if (placeholder) errors.push('placeholder_secret');

  // Exact values: the Worker selects the Durable Object with these unmodified.
  if (!isValidWorkspaceId(env.WORKSPACE_ID)) errors.push('invalid_workspace_id');
  const jurisdiction = env.WORKSPACE_JURISDICTION ?? '';
  if (jurisdiction !== '' && jurisdiction !== 'eu' && jurisdiction !== 'fedramp') {
    errors.push('invalid_workspace_jurisdiction');
  }
  if (!isValidRecoveryEpoch(env.ANALYSIS_RECOVERY_EPOCH)) errors.push('invalid_analysis_recovery_epoch');
  const bootstrap = env.WORKSPACE_BOOTSTRAP ?? '';
  if (bootstrap !== '' && bootstrap !== 'open' && bootstrap !== 'recovery') {
    errors.push('invalid_workspace_bootstrap');
  }

  if (!bindings.workspaceStore) errors.push('missing_workspace_store_binding');
  if (!bindings.analysisQueue) errors.push('missing_analysis_queue_binding');
  return errors;
}

/** Maps a workspace readiness result to a public error, or null when ready. */
export function workspaceReadinessError(readiness: StoreReadiness | null | undefined): WorkspaceReadinessError | null {
  if (!readiness || typeof readiness !== 'object') return 'workspace_unavailable';
  if (readiness.status === 'ready') {
    return readiness.maintenance === 'open' ? null : 'workspace_maintenance';
  }
  if (readiness.status === 'held') {
    switch (readiness.reason) {
      case 'maintenance':
        return 'workspace_maintenance';
      case 'workspace-uninitialized':
        return 'workspace_uninitialized';
      case 'workspace-unconfigured':
        return 'workspace_unconfigured';
      case 'schema-unsupported':
        return 'workspace_schema_unsupported';
      case 'workspace-identity-mismatch':
        return 'workspace_identity_mismatch';
      case 'recovery-epoch-mismatch':
        return 'workspace_recovery_epoch_mismatch';
      default:
        return 'workspace_unavailable';
    }
  }
  return 'workspace_unavailable';
}

export function getPublicConfig(
  env: ConfigEnv = process.env,
  bindings?: WorkerBindingPresence,
): PublicConfigView {
  const transport = resolveAITransport(env);
  if (!transport.ok) return { aiTransport: null, ready: false, errors: [transport.error] };
  const errors = validateDeploymentConfig(env, bindings ?? workerBindingPresence());
  return { aiTransport: transport.transport, ready: errors.length === 0, errors };
}
