// Read-only verification of a deployed installation through its public
// readiness endpoints plus the local installation config. It never
// authenticates, writes, dispatches work or calls a provider.
//
// A closed workers.dev hostname is a negative check, never the canonical
// readiness target. Public endpoints alone cannot prove which Worker owns a route.

import { setTimeout as sleep } from 'node:timers/promises';
import { accessVarProblems, bootstrapProblems, gatewayVarProblems, missingInstallationVars } from '../deploy.mjs';
import {
  GATEWAY_ADMIN_TOKEN_ENV,
  InstallerError,
  JURISDICTIONS,
  PROVIDER_KEYS,
  REFUSED,
  customWorkersDevProblem,
  isOwnWorkersDevHost,
  isWorkersDevOrigin,
  validateOrigin,
  WORKSPACE_ID_PATTERN,
} from './model.mjs';
import { buildInstallationConfig, configDrift, identityDiff, installationIdentity, readInstallationConfig } from './state.mjs';
import { gatewayChecks } from './gateway.mjs';

/** Remote gates this command cannot establish. */
const REMOTE_GATES = [
  'analysisQueue is binding presence only: it does not prove the Queue consumer is registered or consuming messages.',
  'Durable Object alarm wake-up after inactivity is not exercised.',
  'Protected logs (no invocation logs or raw participant URLs) are not inspected.',
  'Point-in-time recovery and operational restore are not rehearsed.',
  'No provider call is made: live provider compatibility needs a separately authorized smoke.',
  'Canonical-origin cookies, sign-in and the participant flow are not exercised.',
];

export const LIMITATIONS = [
  ...REMOTE_GATES,
  'The deployed version and remote vars/secrets are not read back: the version shown is the last deploy this installer recorded, so a wrangler rollback or dashboard deploy is not detected.',
];

/** verify --config: no receipt, so no recorded version and no workers.dev URL to tie the origin to. */
export const CONFIG_LIMITATIONS = [
  ...REMOTE_GATES,
  'The deployed version and remote vars/secrets are not read back, and no installer receipt is read or updated: the receipt\'s deployments and its verify Version do not include this deploy.',
  'Only APP_BASE_URL is probed: without a receipt the Worker\'s own workers.dev URL is unknown, so another Worker answering that origin would look the same.',
];

export const CUSTOM_ORIGIN_LIMITATION = 'Routing of the custom origin to this Worker is not proven: another Worker answering the public readiness endpoints would look the same.';

/** The installation's Cloudflare AI Gateway: what verify cannot establish. */
export const GATEWAY_LIMITATION = 'AI Gateway pass-through per provider is not exercised: no request reaches a provider through the gateway, and the bound Run token is not probed (its value is not readable).';
export const GATEWAY_UNCHECKED_LIMITATION = `AI Gateway settings and stored logs were not read: ${GATEWAY_ADMIN_TOKEN_ENV} (AI Gateway Read) was not set for this run.`;
/** verify --config: without a receipt the gateway cannot be tied to this installation, so it is never read. */
export const GATEWAY_CONFIG_UNCHECKED_LIMITATION = `AI Gateway settings and stored logs were not read: verify --config has no receipt to tie the gateway to this installation and makes no Cloudflare API call, whatever ${GATEWAY_ADMIN_TOKEN_ENV} holds. Run verify --install <name> --env <env> with ${GATEWAY_ADMIN_TOKEN_ENV} (AI Gateway Read) from the workstation that holds the receipt.`;

export function limitationsFor(receipt, { gatewayChecked }) {
  return [
    ...LIMITATIONS,
    ...(receipt.origin && !isWorkersDevOrigin(receipt.origin) ? [CUSTOM_ORIGIN_LIMITATION] : []),
    GATEWAY_LIMITATION,
    ...(gatewayChecked ? [] : [GATEWAY_UNCHECKED_LIMITATION]),
  ];
}

// Readiness codes that end a wait at once: configuration or restore problems
// that no amount of waiting clears. Every other code keeps a wait going until
// its budget runs out, notably workspace_uninitialized and
// workspace_unconfigured: right after `cf workers secrets bulk-edit` the object can
// briefly run the version whose env lacks the epoch (staging, 2026-09-24).
export const TERMINAL_WORKSPACE_ERRORS = [
  'workspace_identity_mismatch',
  'workspace_schema_unsupported',
  'workspace_recovery_epoch_mismatch',
];

async function getJson(origin, pathname, timeoutMs) {
  const url = new URL(pathname, origin);
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Reported as a non-JSON response below.
    }
    return { status: response.status, body };
  } catch (error) {
    return { status: 0, body: null, error: error?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
}

export async function probeDeployment(origin, { timeoutMs = 10_000 } = {}) {
  return {
    health: await getJson(origin, '/api/health/ready', timeoutMs),
    readiness: await getJson(origin, '/api/config/readiness', timeoutMs),
  };
}

const safeCodes = (errors) => (Array.isArray(errors) ? errors.filter((code) => typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code)) : []);

function responseDetail(response) {
  if (response.status === 0) return response.error;
  if (response.status >= 300 && response.status < 400) return `redirected (${response.status})`;
  if (!response.body || typeof response.body !== 'object') return `HTTP ${response.status}, not JSON`;
  return `HTTP ${response.status}`;
}

/** Classify one probe: ready | held-maintenance | not-ready | unreachable. */
export function evaluateProbe(probe) {
  const { health, readiness } = probe;
  const h = health.body && typeof health.body === 'object' ? health.body : {};
  const r = readiness.body && typeof readiness.body === 'object' ? readiness.body : {};
  const hc = h.checks && typeof h.checks === 'object' ? h.checks : {};
  const errors = safeCodes(r.errors);
  const checks = [];
  const add = (id, ok, detail = '') => checks.push({ id, ok: Boolean(ok), detail });

  add('health.response', [200, 503].includes(health.status) && health.body, responseDetail(health));
  add('health.ready', health.status === 200 && h.ready === true, `ready=${h.ready}`);
  add('health.configuration', hc.configuration === true, `configuration=${hc.configuration}`);
  add('health.workspaceStore', hc.workspaceStore === true, `workspaceStore=${hc.workspaceStore}`);
  add('health.analysisQueue', hc.analysisQueue === true, `analysisQueue=${hc.analysisQueue} (binding presence only)`);
  add('readiness.response', readiness.status === 200 && readiness.body, responseDetail(readiness));
  add('readiness.ready', r.ready === true, `ready=${r.ready}${errors.length ? `, errors ${errors.join(', ')}` : ''}`);

  let status;
  if (health.status === 0 && readiness.status === 0) status = 'unreachable';
  else if (checks.every((check) => check.ok)) status = 'ready';
  else if (
    errors.length === 1 && errors[0] === 'workspace_maintenance'
    && hc.configuration === true && hc.analysisQueue === true
  ) status = 'held-maintenance';
  else status = 'not-ready';
  const terminal = errors.find((code) => TERMINAL_WORKSPACE_ERRORS.includes(code)) ?? null;
  return { status, checks, errors, terminal };
}

/**
 * Poll until `accept(evaluation)` or the deadline. The first attempt is
 * immediate; the backoff doubles from 0.5 s to 10 s.
 */
export async function pollDeployment(origin, { waitSeconds, accept }) {
  const deadline = Date.now() + waitSeconds * 1000;
  let delay = 500;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const evaluation = evaluateProbe(await probeDeployment(origin));
    if (accept(evaluation) || evaluation.terminal) return { ...evaluation, attempts };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { ...evaluation, attempts };
    await sleep(Math.min(delay, remaining));
    delay = Math.min(delay * 2, 10_000);
  }
}

/** Local check: the installation config still carries the receipt's identity. */
function checkInstallationConfig({ template, receipt, configPath, actual }) {
  if (!actual) return { ok: false, diffs: [`installation config ${configPath} is missing`], templateDrift: [] };
  const bootstrap = receipt.phases?.['workspace-init'] ? '' : receipt.bootstrap;
  const expected = buildInstallationConfig(template, receipt, { bootstrap });
  const owned = [
    'AI_PROVIDER',
    'CF_AI_GATEWAY_ACCOUNT_ID',
    'CF_AI_GATEWAY_ID',
    'CF_ACCESS_TEAM_DOMAIN',
    'CF_ACCESS_AUD',
    'CF_ACCESS_OPERATOR_AUD',
    'APP_BASE_URL',
    'WORKSPACE_ID',
    'WORKSPACE_JURISDICTION',
    'WORKSPACE_BOOTSTRAP',
  ];
  const pick = (identity) => ({ ...identity, vars: Object.fromEntries(owned.map((name) => [name, identity.vars[name]])) });
  const diffs = identityDiff(pick(installationIdentity(expected)), pick(installationIdentity(actual)));
  if (actual.workers_dev !== expected.workers_dev) diffs.push(`workers_dev: expected ${expected.workers_dev}, found ${actual.workers_dev}`);
  if (!receipt.access) {
    diffs.push('receipt has no Cloudflare Access settings recorded (upgrade with update --access-team-domain ... --access-aud ... --access-operator-aud ...)');
  }
  return { ok: diffs.length === 0, diffs, templateDrift: configDrift(template, actual) };
}

/** The Worker's own workers.dev URL from the receipt, or null when none is recorded. */
export function ownWorkerUrl(receipt) {
  const url = receipt.workersDevUrl;
  if (!url) return null;
  try {
    return isOwnWorkersDevHost(new URL(url).hostname, receipt.names.worker) ? url : null;
  } catch {
    return null;
  }
}

/** No credentials, redirects or response bodies leave these probes. */
async function accessEdgeChecks(origin, teamDomain) {
  const checks = [];
  for (const [label, pathname] of Object.entries({ landing: '/', participant: '/p', researcher: '/studies' })) {
    let reply;
    try {
      reply = await fetch(new URL(pathname, origin), {
        redirect: 'manual', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(10_000),
      });
      await reply.body?.cancel();
    } catch { /* reported as unreachable */ }
    const status = reply?.status ?? 0;
    let ok;
    if (pathname === '/studies') {
      const location = reply?.headers.get('location');
      const redirect = location && URL.parse(location, origin);
      ok = [401, 403].includes(status) || ([301, 302, 303, 307, 308].includes(status) && redirect?.origin === `https://${teamDomain}`);
    } else {
      ok = status === 200 && /^text\/html\b/i.test(reply.headers.get('content-type') ?? '');
    }
    checks.push({ id: `access.${label}`, ok: Boolean(ok), detail: `${pathname}: ${status ? 'HTTP ' + status : 'unreachable'}` });
  }
  return checks;
}

async function closedHostnameCheck(url) {
  let ok = false, detail;
  try {
    const response = await fetch(new URL('/api/health/ready', url), { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    ok = [404, 410].includes(response.status);
    detail = `HTTP ${response.status}`;
  } catch (error) {
    ok = error.cause?.code === 'ENOTFOUND';
    detail = ok ? 'no DNS record' : 'could not confirm closure';
  }
  return { id: 'worker.workersDevClosed', ok, detail };
}

/** Wait for an edge configuration change to propagate within the remaining verification budget. */
async function edgeChecks({ origin, teamDomain, probeAccess, closedUrl, deadline }) {
  let delay = 500;
  for (;;) {
    const checks = probeAccess ? await accessEdgeChecks(origin, teamDomain) : [];
    if (closedUrl) checks.push(await closedHostnameCheck(closedUrl));
    const remaining = deadline - Date.now();
    if (checks.every((c) => c.ok) || remaining <= 0) return checks;
    await sleep(Math.min(remaining, delay));
    delay = Math.min(10_000, delay * 2);
  }
}

export async function verifyInstallation({ template, receipt, configPath, waitSeconds = 0, acceptHeld = false, gatewayApi = null, verifyAccessEdge = false }) {
  const actual = readInstallationConfig(configPath);
  const config = checkInstallationConfig({ template, receipt, configPath, actual });
  const accept = (evaluation) => evaluation.status === 'ready' || (acceptHeld && evaluation.status === 'held-maintenance');
  const workerUrl = ownWorkerUrl(receipt);
  const closed = actual?.workers_dev === false;
  const deadline = Date.now() + waitSeconds * 1000;
  const checks = [], targets = [], readinessErrors = [];
  let terminal = null;

  const endpoints = [];
  if (!closed && workerUrl) endpoints.push({ role: 'worker', url: workerUrl });
  if (receipt.origin && (closed || receipt.origin !== workerUrl)) endpoints.push({ role: 'origin', url: receipt.origin });
  if (!closed && !workerUrl) {
    checks.push({ id: 'worker.url', ok: false, detail: `no workers.dev URL of ${receipt.names.worker} is recorded; the origin cannot be tied to this Worker` });
  }
  for (const { role, url } of endpoints) {
    const result = await pollDeployment(url, { waitSeconds: Math.max(0, (deadline - Date.now()) / 1000), accept });
    targets.push({ role, url, status: result.status });
    checks.push(...result.checks.map((c) => role === 'origin' && !closed ? { ...c, id: 'origin.' + c.id } : c));
    for (const code of result.errors) if (!readinessErrors.includes(code)) readinessErrors.push(code);
    terminal ??= result.terminal;
  }
  if (targets.length === 2) {
    const [worker, origin] = targets;
    checks.push({ id: 'origin.agreesWithWorker', ok: worker.status === origin.status, detail: `origin ${origin.status}, workers.dev ${worker.status}` });
  }
  const probeAccess = verifyAccessEdge || (receipt.origin && !isWorkersDevOrigin(receipt.origin) && receipt.access);
  const edge = await edgeChecks({ origin: receipt.origin, teamDomain: receipt.access?.teamDomain, probeAccess, closedUrl: closed && workerUrl, deadline });
  checks.push(...edge);

  const gatewayChecked = Boolean(gatewayApi);
  const gateway = gatewayChecked ? await gatewayChecks({ receipt, api: gatewayApi }) : { checks: [], verdict: 'ok' };
  checks.push(...gateway.checks);

  // A Worker that did not answer ready or held is decided before the
  // gateway, so a gateway verdict always means every Worker answered.
  const answered = targets.length > 0 && targets.every((target) => target.status === targets[0].status) ? targets[0].status : 'not-ready';
  let status;
  if (!config.ok) status = 'config-mismatch';
  else if ((!closed && !workerUrl) || edge.some((c) => !c.ok)) status = 'not-ready';
  else if (answered !== 'ready' && answered !== 'held-maintenance') status = answered;
  else if (gateway.verdict === 'mismatch') status = 'gateway-mismatch';
  else if (gateway.verdict === 'unread') status = 'gateway-unread';
  else status = answered;
  return {
    command: 'verify',
    install: receipt.install,
    env: receipt.env,
    origin: receipt.origin,
    workersDevUrl: workerUrl,
    worker: receipt.names.worker,
    status,
    ok: config.ok && accept({ status }),
    targets,
    checks,
    readinessErrors,
    terminal,
    config,
    limitations: limitationsFor(receipt, { gatewayChecked }),
    verifiedAt: new Date().toISOString(),
  };
}

/**
 * Receipt-less local check of an installation config about to be (or just)
 * deployed by another owner, such as the CI promotion job: the deploy.mjs
 * preconditions a finished installation must meet (template, required vars,
 * WORKSPACE_BOOTSTRAP empty, well-formed gateway identifiers) plus
 * well-formed identity values.
 * Returns { ok, diffs, templateDrift, origin }.
 */
export function checkDeployedConfig({ template, config }) {
  const vars = config.vars ?? {};
  const diffs = [];
  for (const name of missingInstallationVars(vars)) diffs.push(`vars.${name} is empty`);
  diffs.push(...bootstrapProblems(vars));
  diffs.push(...gatewayVarProblems(vars));
  diffs.push(...accessVarProblems(vars));
  if (vars.AI_PROVIDER && !Object.hasOwn(PROVIDER_KEYS, vars.AI_PROVIDER)) diffs.push(`vars.AI_PROVIDER ${JSON.stringify(vars.AI_PROVIDER)} is not a supported provider`);
  if (vars.WORKSPACE_ID && !WORKSPACE_ID_PATTERN.test(vars.WORKSPACE_ID)) diffs.push('vars.WORKSPACE_ID is not ws_ followed by 32 hex characters');
  if (!Object.values(JURISDICTIONS).includes(vars.WORKSPACE_JURISDICTION ?? '')) diffs.push(`vars.WORKSPACE_JURISDICTION ${JSON.stringify(vars.WORKSPACE_JURISDICTION)} is not eu, fedramp or empty`);
  let origin = null;
  if (vars.APP_BASE_URL) {
    try {
      origin = validateOrigin(vars.APP_BASE_URL);
    } catch (error) {
      diffs.push(`vars.APP_BASE_URL: ${error.message.replace(/^invalid --origin: /, '')}`);
    }
  }
  const subdomain = customWorkersDevProblem(config);
  if (subdomain) diffs.push(subdomain);
  return { ok: diffs.length === 0, diffs, templateDrift: configDrift(template, config), origin };
}

/**
 * verify --config: readiness of the origin an installation config names,
 * judged exactly as verifyInstallation() judges each target (evaluateProbe),
 * without a receipt. A held workspace settles the wait (as for update) and is
 * reported as held-maintenance. Nothing is authenticated or written.
 */
export async function verifyConfiguredOrigin({ template, configPath, waitSeconds = 0, verifyAccessEdge = false }) {
  let config;
  try {
    config = readInstallationConfig(configPath);
  } catch {
    throw new InstallerError(`installation config ${configPath} is not valid JSONC`, { exitCode: REFUSED });
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new InstallerError(`installation config ${configPath} ${config ? 'is not a JSON object' : 'does not exist'}`, { exitCode: REFUSED });
  }
  const local = checkDeployedConfig({ template, config });
  const accept = (evaluation) => evaluation.status === 'ready' || evaluation.status === 'held-maintenance';
  const targets = [];
  const checks = [];
  let readinessErrors = [];
  let terminal = null;
  let probed = null;
  let edge = [];
  const deadline = Date.now() + waitSeconds * 1000;
  if (local.origin) {
    probed = await pollDeployment(local.origin, { waitSeconds, accept });
    targets.push({ role: 'origin', url: local.origin, status: probed.status });
    checks.push(...probed.checks);
    readinessErrors = probed.errors;
    terminal = probed.terminal;
    edge = await edgeChecks({
      origin: local.origin, teamDomain: config.vars.CF_ACCESS_TEAM_DOMAIN,
      probeAccess: verifyAccessEdge || (!isWorkersDevOrigin(local.origin) && config.vars.CF_ACCESS_TEAM_DOMAIN), deadline,
    });
    checks.push(...edge);
  }
  const status = !local.ok ? 'config-mismatch' : edge.some((c) => !c.ok) ? 'not-ready' : probed.status;
  return {
    command: 'verify',
    source: 'config',
    configPath,
    install: null,
    env: null,
    origin: local.origin,
    workersDevUrl: null,
    worker: typeof config.name === 'string' ? config.name : null,
    status,
    ok: local.ok && accept({ status }),
    targets,
    checks,
    readinessErrors,
    terminal,
    config: { ok: local.ok, diffs: local.diffs, templateDrift: local.templateDrift },
    limitations: [...CONFIG_LIMITATIONS, GATEWAY_LIMITATION, GATEWAY_CONFIG_UNCHECKED_LIMITATION],
    verifiedAt: new Date().toISOString(),
  };
}
