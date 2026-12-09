// Installer domain model: names, validation and fixed installation facts
//. Pure functions; no I/O.

export class InstallerError extends Error {
  /**
   * @param {string} message operator-facing, never contains secret values
   * @param {{ exitCode?: number, hints?: string[] }} [options]
   */
  constructor(message, { exitCode = 1, hints = [] } = {}) {
    super(message);
    this.name = 'InstallerError';
    this.exitCode = exitCode;
    this.hints = hints;
  }
}

/** Refusal: the requested action would be unsafe or ambiguous. */
export const REFUSED = 2;
/** verify: the workspace is reachable but held in a maintenance state. */
export const HELD = 3;

export const ENVIRONMENTS = ['production', 'staging'];

export const PROVIDER_KEYS = {
  gemini: 'GEMINI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

/** CLI value → WORKSPACE_JURISDICTION var value. */
export const JURISDICTIONS = { eu: 'eu', fedramp: 'fedramp', none: '' };
export const RECOMMENDED_JURISDICTION = 'eu';

export const GENERATED_SECRETS = ['PARTICIPANT_TOKEN_SECRET', 'RATE_LIMIT_SALT', 'OPERATOR_TOKEN'];
export const EPOCH_SECRET = 'ANALYSIS_RECOVERY_EPOCH';
/** The shapes isValidWorkspaceId / isValidRecoveryEpoch accept (src/lib/storage/analysisProtocol.ts). */
export const WORKSPACE_ID_PATTERN = /^ws_[a-f0-9]{32}$/;
export const RECOVERY_EPOCH_PATTERN = /^ep_[a-f0-9]{32}$/;
/** Same Cloudflare Access team hostname and AUD patterns as src/lib/accessUrls.ts and src/lib/accessAuth.ts. */
export const ACCESS_TEAM_DOMAIN_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
export const ACCESS_AUD_PATTERN = /^[A-Za-z0-9]{1,128}$/;

/** Same template-value pattern as scripts/check-setup.mjs and src/lib/deploymentConfig.ts. */
export const SECRET_PLACEHOLDERS = /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ]|example|todo|secret$)/i;

export const BOOTSTRAP_STATES = ['open', 'recovery'];

export const PHASES = [
  'preflight',
  'identity',
  'resources',
  'ai-gateway',
  'config',
  'deploy-initial',
  'secrets',
  'origin',
  'workspace-init',
  'bootstrap-clear',
  'verify',
];

/**
 * 2 adds `providerKeys`, `secretEvents` and the generalized `pendingChange`; a format-1 receipt is migrated in memory on read
 * (state.readReceipt) and written back as 2; the first write keeps the
 * original bytes as receipt.format1.json for a rollback to a release from
 * before format 2 (state.writeReceipt).
 */
export const RECEIPT_FORMAT_VERSION = 2;
export const SUPPORTED_RECEIPT_FORMATS = [1, 2];

/** The AI Gateway Run token: a Worker secret, supplied on protected input. */
export const GATEWAY_TOKEN_SECRET = 'CF_AI_GATEWAY_TOKEN';
/**
 * The Cloudflare API token that creates and reads the installation's gateway
 * (AI Gateway Read + Edit). Read from the installer's own environment only:
 * never bound, forwarded to a child process, written or logged.
 */
export const GATEWAY_ADMIN_TOKEN_ENV = 'CF_AI_GATEWAY_ADMIN_TOKEN';
/** Same rule as src/lib/providers/endpoint.ts (isWellFormedGatewayToken). */
export const MIN_GATEWAY_TOKEN_LENGTH = 32;

const INSTALL_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const CLOUDFLARE_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const ACCOUNT_ID = /^[a-f0-9]{32}$/;
/** CF_AI_GATEWAY_ACCOUNT_ID / CF_AI_GATEWAY_ID rules of src/lib/providers/endpoint.ts. */
export const ACCOUNT_ID_PATTERN = ACCOUNT_ID;
export const GATEWAY_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** The gateway an installation owns: named after its Worker, never `default`. */
export function gatewayIdFor(names) {
  const id = names.worker;
  if (!GATEWAY_ID_PATTERN.test(id) || id === 'default') {
    throw new InstallerError(`derived AI Gateway id "${id}" is not a valid gateway id`, { exitCode: REFUSED });
  }
  return id;
}

export function validateInstallName(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new InstallerError('--install <name> is required', { exitCode: REFUSED });
  }
  if (value.length > 24 || !INSTALL_NAME.test(value)) {
    throw new InstallerError(
      `invalid --install "${value}": use 1-24 lowercase letters, digits and dashes, starting and ending with a letter or digit`,
      { exitCode: REFUSED },
    );
  }
  // 'oi-<x>-staging' must never be both a production and a staging Worker name.
  if (value.endsWith('-staging')) {
    throw new InstallerError(`invalid --install "${value}": the "-staging" suffix is reserved for --env staging`, {
      exitCode: REFUSED,
    });
  }
  return value;
}

export function validateEnvironment(value) {
  if (!ENVIRONMENTS.includes(value)) {
    throw new InstallerError('--env must be production or staging', { exitCode: REFUSED });
  }
  return value;
}

export function validateProvider(value) {
  if (!Object.hasOwn(PROVIDER_KEYS, value)) {
    throw new InstallerError(`--provider must be one of ${Object.keys(PROVIDER_KEYS).join(', ')}`, { exitCode: REFUSED });
  }
  return value;
}

/**
 * `--provider-keys`/`--add-provider-key` value: comma-separated provider
 * names, or `all`. Returns them in PROVIDER_KEYS order, without duplicates.
 */
export function parseProviderList(value, option) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InstallerError(`${option} needs one or more of ${Object.keys(PROVIDER_KEYS).join(', ')} (comma-separated), or all`, { exitCode: REFUSED });
  }
  if (value.trim() === 'all') return Object.keys(PROVIDER_KEYS);
  const requested = value.split(',').map((entry) => entry.trim());
  for (const entry of requested) {
    if (!Object.hasOwn(PROVIDER_KEYS, entry)) {
      throw new InstallerError(`${option}: unknown provider "${entry}"; use ${Object.keys(PROVIDER_KEYS).join(', ')} or all`, { exitCode: REFUSED });
    }
  }
  return Object.keys(PROVIDER_KEYS).filter((provider) => requested.includes(provider));
}

/** The keys an installation binds: always including its default provider. */
export function validateProviderKeys(providerKeys, defaultProvider) {
  if (!providerKeys.includes(defaultProvider)) {
    throw new InstallerError(`--provider-keys must include the default provider ${defaultProvider} (--provider)`, { exitCode: REFUSED });
  }
  return providerKeys;
}

export function validateAccessTeamDomain(value, option = '--access-team-domain') {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!normalized || SECRET_PLACEHOLDERS.test(normalized) || !ACCESS_TEAM_DOMAIN_PATTERN.test(normalized)) {
    throw new InstallerError(`${option} must be <team>.cloudflareaccess.com`, { exitCode: REFUSED });
  }
  return normalized;
}

export function validateAccessAudience(value, option) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || SECRET_PLACEHOLDERS.test(trimmed) || !ACCESS_AUD_PATTERN.test(trimmed)) {
    throw new InstallerError(`${option} must be a Cloudflare Access application AUD tag (1-128 ASCII letters and digits)`, { exitCode: REFUSED });
  }
  return trimmed;
}

export function validateAccessSettings({ teamDomain, aud, operatorAud }) {
  const validTeam = validateAccessTeamDomain(teamDomain, '--access-team-domain');
  const validAud = validateAccessAudience(aud, '--access-aud');
  const validOperatorAud = validateAccessAudience(operatorAud, '--access-operator-aud');
  if (validAud === validOperatorAud) {
    throw new InstallerError('--access-aud and --access-operator-aud must be distinct Cloudflare Access application AUD tags', {
      exitCode: REFUSED,
    });
  }
  return { teamDomain: validTeam, aud: validAud, operatorAud: validOperatorAud };
}

/** Read Access identity from the receipt, or supply what a pre-Access receipt could not record. Never change its identity. */
export function receiptAccess(options, recorded) {
  const { 'access-team-domain': teamDomain, 'access-aud': aud, 'access-operator-aud': operatorAud } = options;
  if (teamDomain === undefined && aud === undefined && operatorAud === undefined) return recorded;
  const access = validateAccessSettings({
    teamDomain: teamDomain ?? recorded?.teamDomain,
    aud: aud ?? recorded?.aud,
    operatorAud: operatorAud ?? recorded?.operatorAud,
  });
  if (recorded && Object.keys(access).some((key) => recorded[key] !== access[key])) {
    throw new InstallerError('the Cloudflare Access settings differ from the receipt', {
      exitCode: REFUSED, hints: ['Change Cloudflare Access settings on a completed installation with update --change-access.'],
    });
  }
  return access;
}

export function validateJurisdiction(value) {
  if (!Object.hasOwn(JURISDICTIONS, value)) {
    throw new InstallerError('--jurisdiction must be eu, fedramp or none', { exitCode: REFUSED });
  }
  return value;
}

export function validateAccountId(value) {
  if (!ACCOUNT_ID.test(value)) throw new InstallerError('--account-id must be a 32-character hexadecimal account ID', { exitCode: REFUSED });
  return value;
}

export function validateCloudflareName(name) {
  if (name.length > 63 || !CLOUDFLARE_NAME.test(name)) {
    throw new InstallerError(`derived resource name "${name}" violates Cloudflare naming rules`, { exitCode: REFUSED });
  }
  return name;
}

/**
 * Resource names are derived once (first apply) and read from the receipt
 * afterwards. Staging always gets a separate Worker, Queue and DLQ.
 */
export function deriveNames(install, environment) {
  const worker = `oi-${install}${environment === 'staging' ? '-staging' : ''}`;
  const names = { worker, queue: `${worker}-analysis`, deadLetterQueue: `${worker}-analysis-dlq` };
  for (const name of Object.values(names)) validateCloudflareName(name);
  return names;
}

/** Every secret an installation binds, for its recorded provider keys. */
export function requiredSecretNames(providerKeys) {
  return [
    ...GENERATED_SECRETS,
    EPOCH_SECRET,
    ...providerKeys.map((provider) => PROVIDER_KEYS[provider]),
    GATEWAY_TOKEN_SECRET,
  ];
}

function isIpLiteral(hostname) {
  if (hostname.startsWith('[')) return true;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

/**
 * Origin rules: HTTPS, no credentials/path/query/fragment, not a
 * local host. Returns the canonical origin string.
 */
export function validateOrigin(raw) {
  const fail = (why) => new InstallerError(`invalid --origin: ${why}`, { exitCode: REFUSED });
  if (typeof raw !== 'string' || raw.trim() !== raw || raw.length === 0) throw fail('empty or surrounded by whitespace');
  if (!/^https:\/\/[^/?#\s]+\/?$/i.test(raw)) throw fail('use https://<host> with no path, query or fragment');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw fail('not a URL');
  }
  if (url.protocol !== 'https:') throw fail('must use https');
  if (url.username || url.password) throw fail('must not contain credentials');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) throw fail('must not be a local host');
  if (isIpLiteral(host)) throw fail('must be a DNS host name, not an IP address');
  if (!host.includes('.')) throw fail('must be a fully qualified host name');
  return url.origin;
}

export function isWorkersDevOrigin(origin) {
  return new URL(origin).hostname.endsWith('.workers.dev');
}

/** Only a configured custom origin needs the alternate hostname closed. */
export function customWorkersDevProblem(config) {
  if (config.workers_dev === false) return null;
  let origin;
  try { origin = validateOrigin(config.vars?.APP_BASE_URL); } catch { return null; }
  return !isWorkersDevOrigin(origin)
    ? 'Set workers_dev to false for a custom APP_BASE_URL so the alternate hostname cannot bypass Access.'
    : null;
}

/** `<worker>.<account subdomain>[.fed].workers.dev` for this exact Worker. */
export function isOwnWorkersDevHost(hostname, worker) {
  const escaped = worker.replace(/[-]/g, '\\-');
  return new RegExp(`^${escaped}\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.fed)?\\.workers\\.dev$`).test(hostname);
}

/**
 * Extract this Worker's workers.dev URL from deploy output. Only the indented
 * target lines of cf's `Deployed <worker> triggers` block count: the
 * bindings table printed earlier echoes plain-text var values (APP_BASE_URL
 * among them) and must not be mistaken for the deployed URL. Returns null
 * when absent; throws when the block names several different URLs for it.
 */
export function workersDevUrlFromOutput(output, worker) {
  const found = new Set();
  const lines = output.split('\n').map((line) => line.replace(/^\s*│ ?/, ''));
  for (let index = 0; index < lines.length; index += 1) {
    const header = /^Deployed (\S+) triggers\b/.exec(lines[index].trim());
    if (!header || header[1] !== worker) continue;
    for (let next = index + 1; next < lines.length && /^\s+\S/.test(lines[next]); next += 1) {
      const target = /^https:\/\/([a-z0-9.-]+\.workers\.dev)$/i.exec(lines[next].trim());
      if (target && isOwnWorkersDevHost(target[1].toLowerCase(), worker)) found.add(`https://${target[1].toLowerCase()}`);
    }
  }
  if (found.size > 1) {
    throw new InstallerError(`deploy output names more than one workers.dev URL for ${worker}; set --origin explicitly`, {
      exitCode: REFUSED,
    });
  }
  return found.size === 1 ? [...found][0] : null;
}

export function installationKey(install, environment) {
  return `${install}-${environment}`;
}
