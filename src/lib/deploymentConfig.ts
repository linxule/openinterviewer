// Server-only deployment configuration and readiness validation.
// Never import this module from client components. The public view exposes
// booleans and stable error identifiers only — never secret or URL values.

import { isLocalHostname, parseAppBaseUrl } from './appBaseUrl';
import { accessTeamDomain } from './accessUrls';
import { workerBinding } from './runtime/workerInvocation';
import { isValidRecoveryEpoch, isValidWorkspaceId } from './storage/analysisProtocol';
import { providerRouteErrors } from './providers/endpoint';
import { PROVIDER_KEY_NAMES } from './providerRegistry';
import type { StoreReadiness } from './storage/types';

export const MIN_SECRET_LENGTH = 32;
const ACCESS_AUD_PATTERN = /^[A-Za-z0-9]{1,128}$/;

export type DeploymentConfigError =
  | 'missing_app_base_url'
  | 'invalid_app_base_url'
  | 'insecure_app_base_url'
  | 'missing_cf_access_team_domain'
  | 'invalid_cf_access_team_domain'
  | 'missing_cf_access_aud'
  | 'invalid_cf_access_aud'
  | 'missing_cf_access_operator_aud'
  | 'invalid_cf_access_operator_aud'
  | 'cf_access_audiences_identical'
  | 'missing_participant_token_secret'
  | 'weak_participant_token_secret'
  | 'missing_rate_limit_salt'
  | 'weak_rate_limit_salt'
  | 'secrets_not_independent'
  | 'missing_ai_provider_key'
  | 'invalid_ai_provider'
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

// Same template-value pattern as scripts/cloudflare/installer/model.mjs.
export const SECRET_PLACEHOLDERS = /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ]|example|todo|secret$)/i;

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

  if (url.protocol !== 'https:' || isLocalHostname(url.hostname)) {
    errors.push('insecure_app_base_url');
  }
}

/**
 * The installation contract: secrets, provider keys and route, workspace
 * identity and bindings.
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

  const rawTeamDomain = present(env.CF_ACCESS_TEAM_DOMAIN);
  if (!rawTeamDomain) errors.push('missing_cf_access_team_domain');
  else if (!isPlaceholder(rawTeamDomain) && !accessTeamDomain(rawTeamDomain)) {
    errors.push('invalid_cf_access_team_domain');
  }

  const rawAud = present(env.CF_ACCESS_AUD);
  const validAud = rawAud && !isPlaceholder(rawAud) && ACCESS_AUD_PATTERN.test(rawAud) ? rawAud : null;
  if (!rawAud) errors.push('missing_cf_access_aud');
  else if (!SECRET_PLACEHOLDERS.test(rawAud) && !validAud) errors.push('invalid_cf_access_aud');

  const rawOperatorAud = present(env.CF_ACCESS_OPERATOR_AUD);
  const validOperatorAud =
    rawOperatorAud && !isPlaceholder(rawOperatorAud) && ACCESS_AUD_PATTERN.test(rawOperatorAud)
      ? rawOperatorAud
      : null;
  if (!rawOperatorAud) errors.push('missing_cf_access_operator_aud');
  else if (!SECRET_PLACEHOLDERS.test(rawOperatorAud) && !validOperatorAud) {
    errors.push('invalid_cf_access_operator_aud');
  }
  if (validAud && validOperatorAud && validAud === validOperatorAud) {
    errors.push('cf_access_audiences_identical');
  }

  const pushChecked = (
    name: 'PARTICIPANT_TOKEN_SECRET' | 'RATE_LIMIT_SALT',
    missing: DeploymentConfigError,
    weak: DeploymentConfigError,
  ): string | null => {
    const raw = present(env[name]);
    if (isPlaceholder(raw)) return null;
    return pushSecretErrors(errors, raw, missing, weak);
  };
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
  if (operatorToken && validOperatorAud && operatorToken === validOperatorAud) {
    errors.push('secrets_not_independent');
  }
  // The AI Gateway Run token is held to the placeholder rule and must
  // differ from every other secret and every provider key.
  const rawGatewayToken = present(env.CF_AI_GATEWAY_TOKEN);
  const gatewayToken = rawGatewayToken && !isPlaceholder(rawGatewayToken) ? rawGatewayToken : null;
  const independent = [participantSecret, rateLimitSalt, operatorToken, gatewayToken]
    .filter((value): value is string => !!value);
  if (
    independent.length >= 2
    && new Set(independent).size !== independent.length
    && !errors.includes('secrets_not_independent')
  ) {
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
  // consumer agree.
  errors.push(...providerRouteErrors(env));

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
  const errors = validateDeploymentConfig(env, bindings ?? workerBindingPresence());
  return { ready: errors.length === 0, errors };
}
