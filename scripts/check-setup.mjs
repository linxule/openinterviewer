#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

import { MAX_LOGIN_BODY_BYTES, loginBodyBytes } from './cloudflare/installer/model.mjs';
import { parseJsonc, isMain } from './cloudflare/lib.mjs';

// One JSONC parser for the checker and the installer, so both read
// wrangler.jsonc identically.
export { parseJsonc };

const MIN_NODE = [24, 19, 0];
const WORKSPACE_ID_PATTERN = /^ws_[a-f0-9]{32}$/;
const RECOVERY_EPOCH_PATTERN = /^ep_[a-f0-9]{32}$/;
const WORKSPACE_JURISDICTIONS = new Set(['', 'eu', 'fedramp']);
// Non-empty only while the installer initializes a fresh workspace object.
const WORKSPACE_BOOTSTRAP_STATES = new Set(['', 'open', 'recovery']);
// The analysis consumer contract: one message at a time, bounded platform
// retries, and a dead-letter queue.
const ANALYSIS_CONSUMER_SETTINGS = [
  ['max_batch_size', 1],
  ['max_concurrency', 1],
  ['max_retries', 3],
  ['retry_delay', 30],
];
const AI_PROVIDERS = {
  gemini: { key: 'GEMINI_API_KEY', label: 'Gemini' },
  claude: { key: 'ANTHROPIC_API_KEY', label: 'Claude' },
  openai: { key: 'OPENAI_API_KEY', label: 'OpenAI' },
  openrouter: { key: 'OPENROUTER_API_KEY', label: 'OpenRouter' },
};
const SECRET_PLACEHOLDERS = /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ]|example|todo|secret$)/i;
// SDK environment defaults the Worker refuses whatever their value
// (SDK_ENV_OVERRIDE_NAMES in src/lib/providers/endpoint.ts; a unit test keeps
// the two lists equal).
export const CLOUDFLARE_SDK_OVERRIDE_NAMES = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_LOG',
  'OPENAI_BASE_URL',
  'OPENAI_CUSTOM_HEADERS',
  'OPENAI_LOG',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
  'GOOGLE_GEMINI_BASE_URL',
  'GOOGLE_VERTEX_BASE_URL',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_GENAI_USE_ENTERPRISE',
  'GOOGLE_GENAI_API_VERSION',
  'GOOGLE_GENAI_USER_PROJECT',
  'GOOGLE_GENAI_DEBUG',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'OPENROUTER_BASE_URL',
  'OPENROUTER_DEBUG',
  'OPENROUTER_HTTP_REFERER',
  'OPENROUTER_APP_TITLE',
  'OPENROUTER_APP_CATEGORIES',
];

const ANALYSIS_LANGUAGES = ['en', 'zh', 'fr', 'ja', 'ko', 'es'];

/** ANALYSIS_LANGUAGE: optional; empty is English, otherwise one of the six interview language codes. */
function validateAnalysisLanguage(checks, env) {
  const value = typeof env.ANALYSIS_LANGUAGE === 'string' ? env.ANALYSIS_LANGUAGE.trim() : '';
  if (value === '') return;
  if (ANALYSIS_LANGUAGES.includes(value)) {
    checks.push(check('pass', 'env.ANALYSIS_LANGUAGE.valid', `Analysis is written in ${value}.`));
  } else {
    checks.push(check('error', 'env.ANALYSIS_LANGUAGE.invalid', `ANALYSIS_LANGUAGE must be empty (English) or one of ${ANALYSIS_LANGUAGES.join(', ')}; analysis would stay in English.`));
  }
}

function check(status, code, message) {
  return { status, code, message };
}

export function parseDotenv(text) {
  const parsed = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const [, name, rawValue] = match;
    let value = rawValue.trim();

    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }

    parsed[name] = value;
  }

  return parsed;
}

function parseVersion(version) {
  const match = String(version).replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1).map(Number) : null;
}

function versionAtLeast(actual, minimum) {
  for (let index = 0; index < minimum.length; index += 1) {
    if (actual[index] > minimum[index]) return true;
    if (actual[index] < minimum[index]) return false;
  }
  return true;
}

function isPresent(env, name) {
  return typeof env[name] === 'string' && env[name].trim().length > 0;
}

function looksLikePlaceholder(value) {
  return SECRET_PLACEHOLDERS.test(value.trim());
}

function addRequiredEnv(checks, env, name, options = {}) {
  if (!isPresent(env, name)) {
    checks.push(check('error', `env.${name}.missing`, `${name} is missing.`));
    return false;
  }

  const value = env[name];
  if (looksLikePlaceholder(value)) {
    checks.push(check('error', `env.${name}.placeholder`, `${name} still contains a placeholder.`));
    return false;
  }

  if (options.minLength && value.length < options.minLength) {
    checks.push(check(
      'error',
      `env.${name}.short`,
      `${name} must be at least ${options.minLength} characters.`,
    ));
    return false;
  }

  // Sign-in reads at most a 1 KiB body and compares the password exactly as
  // stored, so a longer one could never sign in (the readiness check reports
  // it as admin_password_too_long).
  if (options.maxLoginBodyBytes && loginBodyBytes(value) > options.maxLoginBodyBytes) {
    checks.push(check(
      'error',
      `env.${name}.too_long`,
      `${name} is too long: its sign-in request body would exceed ${options.maxLoginBodyBytes} bytes `
        + `(at most ${options.maxLoginBodyBytes - loginBodyBytes('')} ASCII characters; fewer with multi-byte or JSON-escaped characters).`,
    ));
    return false;
  }

  checks.push(check('pass', `env.${name}.present`, `${name} is configured.`));
  return true;
}

// Mirrors src/lib/appBaseUrl.ts: localhost, *.localhost and loopback addresses
// (WHATWG URL already canonicalizes IPv4 and bracketed IPv6 hosts).
function isLocalHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (host === '[::1]') return true;
  const mapped = host.match(/^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/);
  return Boolean(mapped && parseInt(mapped[1], 16) >> 8 === 127);
}

/** APP_BASE_URL: a public HTTPS origin, with no credentials, path, query or fragment. */
function validateAppBaseUrl(checks, env) {
  const name = 'APP_BASE_URL';
  if (!isPresent(env, name)) return;

  try {
    const parsed = new URL(env[name]);
    if (parsed.protocol !== 'https:') {
      checks.push(check('error', `env.${name}.protocol`, `${name} must use HTTPS.`));
      return;
    }
    if (
      parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
      || parsed.username
      || parsed.password
    ) {
      checks.push(check(
        'error',
        `env.${name}.origin`,
        `${name} must be an origin without credentials, a path, query, or fragment.`,
      ));
      return;
    }
    if (isLocalHostname(parsed.hostname)) {
      checks.push(check('error', `env.${name}.local`, `${name} must be a public origin, not localhost.`));
      return;
    }
    checks.push(check('pass', `env.${name}.valid`, `${name} has a valid URL shape.`));
  } catch {
    checks.push(check('error', `env.${name}.invalid`, `${name} is not a valid URL.`));
  }
}

function validateIndependentSecrets(checks, env, names) {
  const configured = names.filter((name) => isPresent(env, name));
  for (let left = 0; left < configured.length; left += 1) {
    for (let right = left + 1; right < configured.length; right += 1) {
      if (env[configured[left]] === env[configured[right]]) {
        checks.push(check(
          'error',
          `env.secrets.duplicate.${configured[left]}.${configured[right]}`,
          `${configured[left]} and ${configured[right]} must be independent values.`,
        ));
      }
    }
  }
}

// ANALYSIS_RECOVERY_EPOCH is not sensitive; it is a secret binding so that
// `wrangler rollback` to a version from before a rotation lists it as a
// changed secret and asks for confirmation, where a var would roll back with
// no prompt at all. That prompt is a warning, not a guard: it defaults to yes
// and wrangler answers it yes by itself without a TTY or in CI, so it does not
// stop an older epoch being reinstated.
const SECRET_NAMES = [
  'ADMIN_PASSWORD',
  'SESSION_SECRET',
  'PARTICIPANT_TOKEN_SECRET',
  'RATE_LIMIT_SALT',
  'OPERATOR_TOKEN',
  'ANALYSIS_RECOVERY_EPOCH',
  'CF_AI_GATEWAY_TOKEN',
  ...Object.values(AI_PROVIDERS).map((provider) => provider.key),
];
// Same rules as providerRouteErrors in src/lib/providers/endpoint.ts.
const CF_AI_GATEWAY_ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/;
const CF_AI_GATEWAY_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MIN_CF_AI_GATEWAY_TOKEN_LENGTH = 32;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringVars(config) {
  const vars = isRecord(config?.vars) ? config.vars : {};
  return Object.fromEntries(Object.entries(vars).filter(([, value]) => typeof value === 'string'));
}

function validateFormat(checks, env, name, pattern, description) {
  const value = env[name];
  if (typeof value !== 'string' || value.length === 0) {
    checks.push(check('error', `env.${name}.missing`, `${name} is missing.`));
  } else if (!pattern.test(value)) {
    checks.push(check('error', `env.${name}.invalid`, `${name} must be ${description}.`));
  } else {
    checks.push(check('pass', `env.${name}.valid`, `${name} has a valid format.`));
  }
}

function validateWorkspaceStoreBinding(checks, config) {
  const bindings = Array.isArray(config.durable_objects?.bindings) ? config.durable_objects.bindings : [];
  const binding = bindings.find((item) => isRecord(item) && item.name === 'WORKSPACE_STORE');
  if (!binding || !isNonEmptyString(binding.class_name)) {
    checks.push(check('error', 'wrangler.WORKSPACE_STORE.missing', 'Declare the WORKSPACE_STORE Durable Object binding.'));
    return;
  }
  if (binding.script_name !== undefined) {
    checks.push(check('error', 'wrangler.WORKSPACE_STORE.external', 'WORKSPACE_STORE must be implemented by this Worker, not another script.'));
    return;
  }
  const className = binding.class_name;
  const migrations = Array.isArray(config.migrations) ? config.migrations.filter(isRecord) : [];
  const listed = (field) => migrations.some((migration) => (
    Array.isArray(migration[field]) && migration[field].includes(className)
  ));
  if (!listed('new_sqlite_classes') || listed('new_classes') || listed('deleted_classes')) {
    checks.push(check(
      'error',
      'wrangler.WORKSPACE_STORE.sqlite',
      'WORKSPACE_STORE must be created by a new_sqlite_classes migration and never deleted.',
    ));
    return;
  }
  checks.push(check('pass', 'wrangler.WORKSPACE_STORE.valid', 'The SQLite-backed WORKSPACE_STORE Durable Object is declared.'));
}

function validateAnalysisQueue(checks, config) {
  const queues = isRecord(config.queues) ? config.queues : {};
  const producers = Array.isArray(queues.producers) ? queues.producers : [];
  const producer = producers.find((item) => isRecord(item) && item.binding === 'ANALYSIS_QUEUE');
  if (!producer || !isNonEmptyString(producer.queue)) {
    checks.push(check('error', 'wrangler.ANALYSIS_QUEUE.producer.missing', 'Declare the ANALYSIS_QUEUE producer binding.'));
    return;
  }
  checks.push(check('pass', 'wrangler.ANALYSIS_QUEUE.producer.present', 'The ANALYSIS_QUEUE producer is declared.'));

  const consumers = (Array.isArray(queues.consumers) ? queues.consumers : [])
    .filter((item) => isRecord(item) && item.queue === producer.queue);
  if (consumers.length === 0) {
    checks.push(check('error', 'wrangler.ANALYSIS_QUEUE.consumer.missing', 'This Worker must consume the same queue that ANALYSIS_QUEUE produces to.'));
    return;
  }
  if (consumers.length > 1) {
    checks.push(check('error', 'wrangler.ANALYSIS_QUEUE.consumer.duplicate', 'Declare exactly one consumer for the analysis queue.'));
    return;
  }
  const [consumer] = consumers;
  let valid = true;
  for (const [field, expected] of ANALYSIS_CONSUMER_SETTINGS) {
    if (consumer[field] !== expected) {
      valid = false;
      checks.push(check(
        'error',
        `wrangler.ANALYSIS_QUEUE.consumer.${field}`,
        `The analysis queue consumer must set ${field} to ${expected}.`,
      ));
    }
  }
  if (!isNonEmptyString(consumer.dead_letter_queue) || consumer.dead_letter_queue === producer.queue) {
    valid = false;
    checks.push(check(
      'error',
      'wrangler.ANALYSIS_QUEUE.consumer.dead_letter_queue',
      'The analysis queue consumer must name a separate dead_letter_queue.',
    ));
  }
  if (valid) {
    checks.push(check('pass', 'wrangler.ANALYSIS_QUEUE.consumer.valid', 'The analysis queue consumer settings are valid.'));
  }
}

function validateWranglerConfig(checks, wrangler) {
  if (!wrangler) {
    checks.push(check('warn', 'wrangler.unchecked', 'The Wrangler configuration was not checked.'));
    return;
  }
  if (wrangler.error === 'missing') {
    checks.push(check('error', 'wrangler.config.missing', 'The Wrangler configuration file was not found.'));
    return;
  }
  if (wrangler.error || !isRecord(wrangler.config)) {
    checks.push(check('error', 'wrangler.config.invalid', 'The Wrangler configuration is not valid JSONC.'));
    return;
  }
  const { config } = wrangler;

  validateWorkspaceStoreBinding(checks, config);
  validateAnalysisQueue(checks, config);

  const vars = isRecord(config.vars) ? config.vars : {};
  for (const name of SECRET_NAMES) {
    if (isNonEmptyString(vars[name])) {
      checks.push(check('error', `wrangler.vars.${name}.secret`, `${name} must be a Worker secret, not a plain-text var.`));
    }
  }

  // Automatic invocation logs and traces record raw request URLs, including
  // participant entry codes.
  const observability = isRecord(config.observability) ? config.observability : {};
  const logs = isRecord(observability.logs) ? observability.logs : {};
  const logsEnabled = logs.enabled ?? observability.enabled ?? false;
  if (logsEnabled && logs.invocation_logs !== false) {
    checks.push(check(
      'error',
      'wrangler.observability.invocation_logs',
      'Set observability.logs.invocation_logs to false; invocation logs capture participant URLs.',
    ));
  }
  if (isRecord(observability.traces) && observability.traces.enabled === true) {
    checks.push(check(
      'error',
      'wrangler.observability.traces',
      'Keep automatic traces disabled; they capture participant URLs.',
    ));
  }
  if (config.logpush === true) {
    checks.push(check(
      'error',
      'wrangler.logpush',
      'Keep logpush disabled; Workers Trace Events export request URLs, including participant entry codes.',
    ));
  }
  for (const field of ['tail_consumers', 'streaming_tail_consumers']) {
    if (Array.isArray(config[field]) && config[field].length > 0) {
      checks.push(check(
        'error',
        `wrangler.${field}`,
        `Remove ${field}; Tail Workers receive request URLs, including participant entry codes.`,
      ));
    }
  }
  if (isRecord(config.env) && Object.keys(config.env).length > 0) {
    checks.push(check(
      'warn',
      'wrangler.env.unchecked',
      'Named Wrangler environments are not checked; they do not inherit bindings from the top level.',
    ));
  }
}

// With cloudflare-gateway, the installation's AI Gateway identifiers (exact
// values) and an independent Run token; on direct, no identifiers. A bound
// token is allowed on direct, where it is never sent.
function validateAiGateway(checks, env, aiTransport) {
  const accountId = typeof env.CF_AI_GATEWAY_ACCOUNT_ID === 'string' ? env.CF_AI_GATEWAY_ACCOUNT_ID : '';
  const gatewayId = typeof env.CF_AI_GATEWAY_ID === 'string' ? env.CF_AI_GATEWAY_ID : '';
  const token = typeof env.CF_AI_GATEWAY_TOKEN === 'string' ? env.CF_AI_GATEWAY_TOKEN : '';
  if (token) {
    if (looksLikePlaceholder(token)) {
      checks.push(check('error', 'env.CF_AI_GATEWAY_TOKEN.placeholder', 'CF_AI_GATEWAY_TOKEN still contains a placeholder.'));
    }
    const others = ['ADMIN_PASSWORD', 'SESSION_SECRET', 'PARTICIPANT_TOKEN_SECRET', 'RATE_LIMIT_SALT', 'OPERATOR_TOKEN',
      ...Object.values(AI_PROVIDERS).map((provider) => provider.key)];
    if (others.some((name) => env[name] === token)) {
      checks.push(check('error', 'env.CF_AI_GATEWAY_TOKEN.independent', 'CF_AI_GATEWAY_TOKEN must differ from every other secret and provider key.'));
    }
  }
  if (aiTransport !== 'cloudflare-gateway') {
    if (accountId || gatewayId) {
      checks.push(check(
        'error',
        'env.cloudflare.gatewayWithoutTransport',
        'CF_AI_GATEWAY_ACCOUNT_ID and CF_AI_GATEWAY_ID must be empty unless AI_TRANSPORT is cloudflare-gateway.',
      ));
    }
    return;
  }
  if (!CF_AI_GATEWAY_ACCOUNT_ID_PATTERN.test(accountId)) {
    checks.push(check('error', 'env.CF_AI_GATEWAY_ACCOUNT_ID.invalid', 'CF_AI_GATEWAY_ACCOUNT_ID must be the 32-character lowercase hex Cloudflare account ID.'));
  }
  if (!CF_AI_GATEWAY_ID_PATTERN.test(gatewayId) || gatewayId === 'default') {
    checks.push(check('error', 'env.CF_AI_GATEWAY_ID.invalid', 'CF_AI_GATEWAY_ID must name this installation\'s own gateway (lowercase letters, digits and hyphens; not default).'));
  }
  if (!token) {
    checks.push(check('error', 'env.CF_AI_GATEWAY_TOKEN.missing', 'CF_AI_GATEWAY_TOKEN (the AI Gateway Run token) is required with cloudflare-gateway.'));
  } else if (token.length < MIN_CF_AI_GATEWAY_TOKEN_LENGTH || /\s/.test(token)) {
    checks.push(check('error', 'env.CF_AI_GATEWAY_TOKEN.weak', `CF_AI_GATEWAY_TOKEN must be at least ${MIN_CF_AI_GATEWAY_TOKEN_LENGTH} characters with no whitespace.`));
  }
  if (!checks.some((item) => item.status === 'error' && item.code.startsWith('env.CF_AI_GATEWAY'))) {
    checks.push(check('pass', 'env.cloudflare.gateway.valid', 'Provider requests go through this installation\'s Cloudflare AI Gateway.'));
  }
}

/**
 * Checks the installation's configuration: the environment the Worker would
 * receive and its Wrangler configuration.
 *
 * `env` is the effective environment of the check (env files plus, without
 * --env-file, the shell). `configEnv` is the env files alone: together with
 * the wrangler vars it is what the Worker can receive, never the shell running
 * this check. Without `configEnv`, `env` is the configuration.
 *
 * @param {{ env?: Record<string, string | undefined>, configEnv?: Record<string, string | undefined>,
 *   nodeVersion?: string, wrangler?: { config?: unknown, error?: string } | null }} [options]
 */
export function validateSetup({
  env: givenEnv = {},
  configEnv,
  nodeVersion = process.versions.node,
  wrangler,
} = {}) {
  const checks = [];
  const parsedNode = parseVersion(nodeVersion);
  if (!parsedNode || !versionAtLeast(parsedNode, MIN_NODE)) {
    checks.push(check('error', 'node.unsupported', 'Node.js 24.19.0 or newer is required.'));
  } else {
    checks.push(check('pass', 'node.supported', 'The Node.js version is supported.'));
  }

  // Wrangler vars are the deployed non-secret configuration; an env file
  // overrides them, as `wrangler dev` does with .dev.vars.
  const env = { ...stringVars(wrangler?.config), ...givenEnv };
  const deploymentEnv = { ...stringVars(wrangler?.config), ...(configEnv ?? givenEnv) };

  addRequiredEnv(checks, env, 'SESSION_SECRET', { minLength: 32 });
  addRequiredEnv(checks, env, 'PARTICIPANT_TOKEN_SECRET', { minLength: 32 });
  addRequiredEnv(checks, env, 'RATE_LIMIT_SALT', { minLength: 32 });
  addRequiredEnv(checks, env, 'ADMIN_PASSWORD', { minLength: 16, maxLoginBodyBytes: MAX_LOGIN_BODY_BYTES });
  addRequiredEnv(checks, env, 'APP_BASE_URL');
  validateAppBaseUrl(checks, env);
  validateAnalysisLanguage(checks, env);

  const aiTransport = isPresent(env, 'AI_TRANSPORT') ? env.AI_TRANSPORT.trim() : 'direct';
  if (aiTransport !== 'direct' && aiTransport !== 'cloudflare-gateway') {
    checks.push(check('error', 'env.AI_TRANSPORT.invalid', 'AI_TRANSPORT must be direct or cloudflare-gateway.'));
  } else {
    checks.push(check('pass', 'env.AI_TRANSPORT.valid', `AI transport is ${aiTransport}.`));
  }
  validateAiGateway(checks, env, aiTransport);

  const selectedProvider = isPresent(env, 'AI_PROVIDER') ? env.AI_PROVIDER.trim() : 'gemini';
  const providerConfig = Object.prototype.hasOwnProperty.call(AI_PROVIDERS, selectedProvider)
    ? AI_PROVIDERS[selectedProvider]
    : undefined;
  if (!providerConfig) {
    checks.push(check('error', 'env.AI_PROVIDER.invalid', 'AI_PROVIDER must be gemini, claude, openai, or openrouter.'));
  } else if (!isPresent(env, providerConfig.key)) {
    checks.push(check(
      'error',
      `env.AI_PROVIDER.${selectedProvider}`,
      `AI_PROVIDER selects ${providerConfig.label} but ${providerConfig.key} is missing.`,
    ));
  } else if (!looksLikePlaceholder(env[providerConfig.key])) {
    checks.push(check('pass', 'env.aiProvider.present', `The ${providerConfig.label} provider key is configured.`));
  }
  // AI_PROVIDER is the default provider; any of the four keys may be bound
  // besides it, and every bound key is held to the placeholder rule.
  const boundProviders = [];
  const unboundProviders = [];
  for (const [id, provider] of Object.entries(AI_PROVIDERS)) {
    if (!isPresent(env, provider.key)) {
      unboundProviders.push(id);
      continue;
    }
    boundProviders.push(id);
    if (looksLikePlaceholder(env[provider.key])) {
      checks.push(check('error', `env.${provider.key}.placeholder`, `${provider.key} still contains a placeholder.`));
    }
  }
  checks.push(check(
    'pass',
    'env.aiProviderKeys',
    `Provider keys bound: ${boundProviders.join(', ') || 'none'}; not bound: ${unboundProviders.join(', ') || 'none'}.`,
  ));
  const overrides = CLOUDFLARE_SDK_OVERRIDE_NAMES.filter((name) => typeof deploymentEnv[name] === 'string');
  if (overrides.length > 0) {
    checks.push(check(
      'error',
      'env.cloudflare.sdkOverride',
      `Remove ${overrides.join(', ')}: every provider SDK gets an explicit endpoint, and SDK environment overrides (base URLs, auth tokens, custom headers, logging, Vertex selection) are refused.`,
    ));
  }
  const shellOnly = CLOUDFLARE_SDK_OVERRIDE_NAMES.filter((name) => typeof env[name] === 'string' && typeof deploymentEnv[name] !== 'string');
  if (shellOnly.length > 0) {
    checks.push(check(
      'warn',
      'env.cloudflare.sdkOverride.shell',
      `${shellOnly.join(', ')} ${shellOnly.length === 1 ? 'is' : 'are'} set only in the shell running this check, not in wrangler vars or an env file; the Worker never receives this shell's environment, so ${shellOnly.length === 1 ? 'it is' : 'they are'} not refused. Declare an override as a var or secret and it is.`,
    ));
  }

  validateFormat(checks, env, 'WORKSPACE_ID', WORKSPACE_ID_PATTERN, 'ws_ followed by 32 lowercase hex characters');
  validateFormat(
    checks,
    env,
    'ANALYSIS_RECOVERY_EPOCH',
    RECOVERY_EPOCH_PATTERN,
    'ep_ followed by 32 lowercase hex characters',
  );
  if (!WORKSPACE_JURISDICTIONS.has(env.WORKSPACE_JURISDICTION ?? '')) {
    checks.push(check('error', 'env.WORKSPACE_JURISDICTION.invalid', 'WORKSPACE_JURISDICTION must be empty, eu, or fedramp.'));
  } else {
    checks.push(check('pass', 'env.WORKSPACE_JURISDICTION.valid', 'WORKSPACE_JURISDICTION is valid.'));
  }
  const bootstrap = env.WORKSPACE_BOOTSTRAP ?? '';
  if (!WORKSPACE_BOOTSTRAP_STATES.has(bootstrap)) {
    checks.push(check('error', 'env.WORKSPACE_BOOTSTRAP.invalid', 'WORKSPACE_BOOTSTRAP must be empty, open, or recovery.'));
  } else if (bootstrap) {
    checks.push(check(
      'warn',
      'env.WORKSPACE_BOOTSTRAP.active',
      'WORKSPACE_BOOTSTRAP is set. Clear it once the workspace is initialized; while set, a changed workspace identity, jurisdiction or Worker name initializes an empty writable workspace.',
    ));
  }

  // Operator routes refuse without this token; the rest of the installation works.
  if (isPresent(env, 'OPERATOR_TOKEN')) {
    addRequiredEnv(checks, env, 'OPERATOR_TOKEN', { minLength: 32 });
  } else {
    checks.push(check(
      'warn',
      'env.OPERATOR_TOKEN.missing',
      'OPERATOR_TOKEN is not set; maintenance, backup and recovery operator actions stay unavailable until it is.',
    ));
  }

  validateIndependentSecrets(checks, env, [
    'ADMIN_PASSWORD',
    'SESSION_SECRET',
    'PARTICIPANT_TOKEN_SECRET',
    'RATE_LIMIT_SALT',
    'OPERATOR_TOKEN',
  ]);
  validateWranglerConfig(checks, wrangler);

  return { ok: !checks.some((item) => item.status === 'error'), checks };
}

function parseArgs(argv) {
  const args = {
    json: false,
    envFile: undefined,
    wranglerConfig: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--wrangler-config') {
      args.wranglerConfig = argv[index + 1];
      index += 1;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--env-file') {
      args.envFile = argv[index + 1];
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

function loadLocalEnvironment(cwd, envFile) {
  const loaded = {};
  const sources = [];
  const nodeEnv = process.env.NODE_ENV || 'development';
  const candidates = envFile
    ? [envFile]
    : ['.env', `.env.${nodeEnv}`, '.env.local', `.env.${nodeEnv}.local`];

  for (const candidate of candidates) {
    const absolute = path.resolve(cwd, candidate);
    if (!fs.existsSync(absolute)) continue;
    Object.assign(loaded, parseDotenv(fs.readFileSync(absolute, 'utf8')));
    sources.push(path.relative(cwd, absolute) || path.basename(absolute));
  }

  // An explicitly requested file is an isolated, deterministic audit target.
  // Without --env-file, the shell's environment overrides the local files.
  // configEnv is the files alone: the SDK-override check reads only what can
  // reach the Worker.
  return { env: envFile ? loaded : { ...loaded, ...process.env }, configEnv: loaded, sources };
}

function loadWranglerConfig(cwd, configPath) {
  const absolute = path.resolve(cwd, configPath);
  const source = path.relative(cwd, absolute) || path.basename(absolute);
  if (!fs.existsSync(absolute)) return { source, error: 'missing' };
  try {
    return { source, config: parseJsonc(fs.readFileSync(absolute, 'utf8')) };
  } catch {
    return { source, error: 'invalid' };
  }
}

function printHuman(report, sources) {
  console.log('OpenInterviewer setup check');
  console.log(`Environment sources: ${sources.length ? sources.join(', ') : 'process environment only'}`);
  for (const item of report.checks) {
    console.log(`${item.status.toUpperCase().padEnd(5)} ${item.message}`);
  }
  console.log(report.ok ? 'Result: ready' : 'Result: setup incomplete');
}

function printHelp() {
  console.log(`Usage: node scripts/check-setup.mjs [options]

Options:
  --env-file PATH         Read a specific env file (for example .dev.vars) instead of
                          the local .env files and this shell's environment
  --wrangler-config PATH  Wrangler configuration to check (default: wrangler.jsonc);
                          its vars are merged beneath the environment, as wrangler
                          dev does. SDK overrides are refused only from wrangler
                          vars and env files; one set only in this shell is
                          reported as a warning
  --json                  Emit redacted machine-readable JSON
  --help                  Show this help

The checker reads names and validates shapes only. It never prints values,
writes secrets, makes network requests, or calls an AI provider. Binding
presence in configuration does not prove that the deployed Queue consumer is
running; installation verification tests that.`);
}

// import.meta.main, not an argv[1] path comparison: Node runs the real path
// of a symlinked script, so that comparison skipped the check and exited 0.
if (isMain(import.meta)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      printHelp();
      process.exit(0);
    }
    const { env, configEnv, sources } = loadLocalEnvironment(process.cwd(), args.envFile);
    const wrangler = loadWranglerConfig(process.cwd(), args.wranglerConfig || 'wrangler.jsonc');
    if (!wrangler.error) sources.push(wrangler.source);
    const report = validateSetup({ env, configEnv, wrangler });
    if (args.json) {
      console.log(JSON.stringify({ ...report, sources }, null, 2));
    } else {
      printHuman(report, sources);
    }
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Setup check failed.');
    process.exit(2);
  }
}
