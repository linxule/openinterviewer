// Access administration is account-scoped. Only an ID returned by Cloudflare for
// this installation authorizes changing an existing application. Names never do.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../lib.mjs';
import { CLOUDFLARE_API_ORIGIN } from './gateway.mjs';
import {
  InstallerError, REFUSED, deriveNames, isWorkersDevOrigin, validateAccessSettings, validateAccessTeamDomain, validateOrigin,
} from './model.mjs';
import { readTokenFile, realpathOfExistingAncestor, resolveTokenFile, validateSuppliedSecret, writeTokenFile } from './secrets.mjs';

export const ACCESS_ADMIN_ENV = 'CF_ACCESS_ADMIN_TOKEN';
const SERVICE_FILE = '--service-token-file';
const refuse = (message) => new InstallerError(message, { exitCode: REFUSED });
const ROLES = ['researcher', 'operator', 'public'];
const EMAIL_ADDRESS = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;
const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const resourceId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);

export function ownerEmail(value) {
  const email = value.trim().toLowerCase();
  if (email.length > 320 || !EMAIL_ADDRESS.test(email)) throw refuse('--owner-email needs a valid email address');
  return email;
}

export function accessInvitations(options, receipt) {
  const stored = receipt?.accessResources?.invitations ?? null;
  if (options['access-emails'] === undefined && options['access-domains'] === undefined) return stored;
  const list = (name, valid) => {
    if (options[name] === undefined) return [];
    const entries = options[name].split(',').map((entry) => entry.trim().toLowerCase());
    if (entries.some((entry) => !valid(entry) || entry.includes('*'))) {
      throw refuse(`--${name} needs comma-separated, explicit ${name === 'access-emails' ? 'email addresses' : 'DNS domains'} (no blanks or wildcards)`);
    }
    return [...new Set(entries)].sort();
  };
  return {
    emails: list('access-emails', (e) => e.length <= 320 && EMAIL_ADDRESS.test(e) && DNS_NAME.test(e.split('@')[1])),
    domains: list('access-domains', (d) => DNS_NAME.test(d)),
  };
}

function destinations(role, host) {
  // A destination URI implicitly includes its descendants. A public override
  // is exact without '*': a second Bypass app at host/ would bypass the host.
  if (role === 'researcher') return [{
    type: 'public', uri: host,
    overrides: ['/', '/favicon.ico', '/api/config/readiness'].map((path_pattern) => ({ path_pattern, behavior: 'public' })),
  }];
  const paths = role === 'operator' ? ['/api/operator/*'] : ['/p', '/demo', '/self-host', '/_next/static/*', '/api/health/*'];
  return paths.map((suffix) => ({ type: 'public', uri: host + suffix }));
}

function hostMatches(uri, host) {
  if (typeof uri !== 'string') return false;
  const destination = URL.parse(uri.includes('://') ? uri : 'https://' + uri);
  if (!destination) return false;
  const pattern = destination.hostname.replace(/\.$/, '');
  // Access hostname wildcards match within a label, not across dots.
  const parts = pattern.split('.');
  const labels = host.split('.');
  return parts.length === labels.length && parts.every((part, i) => {
    if (!part.includes('*')) return part === labels[i];
    return /^[a-z0-9*-]+$/.test(part) && new RegExp('^' + part.replaceAll('*', '.*') + '$').test(labels[i]);
  });
}

function accountAccessApi(ctx, accountId) {
  const token = process.env[ACCESS_ADMIN_ENV];
  if (!token) throw refuse(`provisioning Access needs ${ACCESS_ADMIN_ENV} in the installer environment`);
  ctx.registry.add(validateSuppliedSecret(ACCESS_ADMIN_ENV, token));
  const base = `${CLOUDFLARE_API_ORIGIN}/client/v4/accounts/${accountId}/access/`;
  async function request(method, route, body) {
    let response, envelope;
    try {
      response = await fetch(base + route, {
        method, redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      envelope = await response.json();
    } catch { /* Only the status leaves this boundary; a reply can contain a one-time secret. */ }
    if (!response?.ok || envelope?.success !== true || envelope.result == null) {
      throw new InstallerError(`Cloudflare Access ${method} ${route} failed (${response ? 'HTTP ' + response.status : 'no reply'}); check account permissions and rerun`);
    }
    return envelope;
  }
  async function list(route) {
    const rows = [];
    for (let page = 1; ; page++) {
      const { result, result_info: info } = await request('GET', page === 1 ? route : `${route}?page=${page}`);
      if (!Array.isArray(result) || (info?.page != null && info.page !== page)) throw refuse('incomplete Cloudflare Access listing');
      rows.push(...result);
      const fullPageWithoutTotal = info?.total_pages == null && info?.total_count == null
        && info?.per_page > 0 && result.length === info.per_page;
      if (!(info?.total_pages > page || info?.total_count > rows.length || fullPageWithoutTotal)) return rows;
      if (!result.length || page >= 10000) throw refuse('incomplete Cloudflare Access listing');
    }
  }
  return { request, list };
}

/** Read-only, shared by plan and the preflight of every Access write. */
export async function inspectAccess(ctx, accountId, origin, receipt) {
  if (!origin || isWorkersDevOrigin(validateOrigin(origin))) throw refuse('provisioned Access needs --origin https://<custom-domain>');
  const url = new URL(origin);
  const host = url.hostname;
  if (url.port || !DNS_NAME.test(host)) throw refuse('provisioned Access needs a DNS hostname without a port');
  if (ctx.options['access-aud'] !== undefined || ctx.options['access-operator-aud'] !== undefined) {
    throw refuse('provisioned Access discovers both AUDs; do not combine manual AUD flags with --access-emails or --access-domains');
  }
  const api = accountAccessApi(ctx, accountId);
  const { result: org } = await api.request('GET', 'organizations');
  const teamDomain = validateAccessTeamDomain(org.auth_domain, 'the Access organization auth_domain');
  if (ctx.options['access-team-domain'] !== undefined && validateAccessTeamDomain(ctx.options['access-team-domain']) !== teamDomain) {
    throw refuse('--access-team-domain does not match the account Access organization');
  }
  const apps = await api.list('apps');
  const owned = receipt?.accessResources?.apps ?? {};
  const resources = ROLES.map((role) => {
    const id = owned[role]?.id;
    const exists = Boolean(id && apps.some((app) => app.id === id));
    const targets = destinations(role, host);
    return {
      kind: 'access-app', role, name: targets[0].uri, destinations: targets,
      action: id ? (exists ? 'reuse' : 'MISSING (drift)') : 'create',
    };
  });
  const ids = new Set(ROLES.flatMap((role) => owned[role] ? [owned[role].id] : []));
  for (const app of apps) {
    const uris = [app.domain, ...(app.self_hosted_domains ?? []), ...(app.destinations ?? []).filter((d) => !d.type || d.type === 'public').map((d) => d.uri)];
    if (!ids.has(app.id) && uris.some((uri) => hostMatches(uri, host))) {
      resources.push({ kind: 'access-app', name: `${host} (app ${app.id})`, action: 'COLLISION', reason: 'Access app ID not owned by this receipt' });
    }
  }
  const serviceName = (receipt?.names ?? deriveNames(ctx.install, ctx.environment)).worker + ' operator';
  const tokens = await api.list('service_tokens');
  const serviceId = receipt?.accessResources?.serviceToken?.id;
  const tokenExists = tokens.some((t) => serviceId ? t.id === serviceId : t.name === serviceName);
  resources.push({
    kind: 'access-service-token', name: serviceName,
    action: serviceId ? (tokenExists ? 'reuse' : 'MISSING (drift)') : (tokenExists ? 'COLLISION' : 'create'),
  });
  return { api, host, teamDomain, resources, apps, serviceName };
}

export function assertAccessOwnership(inspection) {
  const problems = inspection.resources.filter((r) => r.action === 'COLLISION' || r.action.startsWith('MISSING'));
  if (problems.length) throw refuse(problems.map((r) => `${r.action}: ${r.kind} ${r.name}; check the host and the matching receipt`).join('; '));
}

/** Validate the output destination before anything is created, including on resume. */
export function serviceTokenDestination(ctx, receipt) {
  const token = receipt?.accessResources?.serviceToken;
  const raw = ctx.options['service-token-file'] ?? token?.pendingFile ?? token?.file;
  if (!raw) throw refuse('provisioned Access needs --service-token-file <new path outside the repository>');
  const file = path.resolve(raw);
  if (file === token?.file && !token.pendingFile) return null; // Delivered; it may now be in a password manager.
  if (token?.file && !token.pendingFile && !ctx.options['change-access']) throw refuse('rotate into a new --service-token-file with update --change-access');
  const destination = resolveTokenFile(file, { ...ctx, previousFile: token?.pendingFile }, SERVICE_FILE);
  const operator = ctx.options['operator-token-file'] ?? receipt?.operatorToken?.file;
  if (operator && realpathOfExistingAncestor(file) === realpathOfExistingAncestor(operator)) {
    throw refuse('--service-token-file and --operator-token-file must be different files');
  }
  return destination;
}

function readServiceFile(ctx, file) {
  const raw = readTokenFile(file, ctx, SERVICE_FILE);
  let credentials;
  try { credentials = JSON.parse(raw); } catch { throw refuse('--service-token-file must contain JSON with CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET'); }
  return serviceHeaders(ctx, credentials);
}

function serviceHeaders(ctx, credentials) {
  return {
    'CF-Access-Client-Id': ctx.registry.add(validateSuppliedSecret('CF_ACCESS_CLIENT_ID', credentials?.CF_ACCESS_CLIENT_ID)),
    'CF-Access-Client-Secret': ctx.registry.add(validateSuppliedSecret('CF_ACCESS_CLIENT_SECRET', credentials?.CF_ACCESS_CLIENT_SECRET)),
  };
}

async function ensureServiceToken(ctx, { api, serviceName }, receipt, destination, save) {
  const token = receipt.accessResources.serviceToken;
  if (destination && !destination.overwrite) {
    token.pendingFile = destination.file;
    delete token.pendingFileDigest;
  }
  // Persist the Access change and its delivery intent before any remote mutation.
  save();
  if (!destination) return token.id;
  if (destination.overwrite) {
    // The client ID survives rotation: only the issued pair proves a file
    // was delivered between our write and the following receipt save.
    const text = readTokenFile(destination.file, ctx, SERVICE_FILE);
    if (!token.id || token.pendingFileDigest !== sha256(text)) {
      throw refuse('the existing --service-token-file does not match the pending delivery; use a new file');
    }
  } else {
    const route = token.id ? `service_tokens/${token.id}/rotate` : 'service_tokens';
    const { result } = await api.request('POST', route, token.id ? undefined : { name: serviceName });
    if (!resourceId(result.id) || (token.id && result.id !== token.id)) throw refuse('unexpected service token ID in the Access reply');
    const credentials = { CF_ACCESS_CLIENT_ID: result.client_id, CF_ACCESS_CLIENT_SECRET: result.client_secret };
    serviceHeaders(ctx, credentials);
    const text = JSON.stringify(credentials, null, 2);
    token.id = result.id;
    token.pendingFileDigest = sha256(text);
    save();
    writeTokenFile(destination, text, SERVICE_FILE);
    ctx.out.step(`Wrote the operator service credentials to ${destination.file} (0600)`);
  }
  token.file = destination.file;
  delete token.pendingFile;
  delete token.pendingFileDigest;
  save();
  return token.id;
}

function sameDestinations(actual, wanted) {
  if (!Array.isArray(actual) || actual.length !== wanted.length) return false;
  return wanted.every((d) => actual.some((a) => {
    const overrides = a.overrides ?? [];
    const expected = d.overrides ?? [];
    return a.uri === d.uri && (a.type ?? 'public') === 'public' && overrides.length === expected.length
      && expected.every((rule) => overrides.some((r) => r.behavior === rule.behavior && r.path_pattern === rule.path_pattern));
  }));
}

async function ensureApp(inspection, receipt, role, policy, save) {
  const { api, host } = inspection;
  const targets = destinations(role, host);
  const body = {
    type: 'self_hosted', name: receipt.names.worker + ' ' + role,
    domain: targets[0].uri, destinations: targets, app_launcher_visible: role === 'researcher',
    ...(role === 'researcher' ? { same_site_cookie_attribute: 'lax' } : {}),
  };
  const apps = receipt.accessResources.apps;
  let owned = apps[role];
  let app;
  if (!owned) {
    app = (await api.request('POST', 'apps', body)).result; // No policies: deny by default.
    if (!resourceId(app.id)) throw refuse('Access app creation returned no ID');
    owned = apps[role] = { id: app.id };
    save();
  } else {
    app = inspection.apps.find((a) => a.id === owned.id);
    if (!sameDestinations(app.destinations, targets) || app.domain !== body.domain
      || (role === 'researcher' && app.same_site_cookie_attribute !== body.same_site_cookie_attribute)) {
      app = (await api.request('PUT', 'apps/' + owned.id, body)).result;
      if (app.id !== owned.id) throw refuse('Access app update returned a different ID');
    }
  }

  // This endpoint can change only policies exclusive to this application, never
  // a reusable policy shared with another app. Read after an interrupted attach.
  const route = 'apps/' + owned.id + '/policies';
  const attached = await api.list(route);
  const current = attached[0];
  if (attached.length > 1 || (current && (!resourceId(current.id) ||
    (owned.policyId ? current.id !== owned.policyId : current.name !== policy.name)))) {
    throw refuse(`unrecognized Access policy attached to the ${role} application; inspect the policies before resuming`);
  }
  const { result } = current
    ? await api.request('PUT', route + '/' + current.id, policy)
    : await api.request('POST', route, policy);
  if (!resourceId(result.id) || (current && current.id !== result.id)) throw refuse('unexpected ID in the Access policy reply');
  owned.policyId = result.id;
  save();
  return app.aud;
}

export async function provisionAccess(ctx, inspection, receipt, invitations, destination, save) {
  assertAccessOwnership(inspection);
  const id = await ensureServiceToken(ctx, inspection, receipt, destination, save);
  const include = [
    ...invitations.emails.map((email) => ({ email: { email } })),
    ...invitations.domains.map((domain) => ({ email_domain: { domain } })),
  ];
  if (!include.length) throw refuse('the researcher Access policy needs at least one invited email or domain');
  const policy = (decision, include, name) => ({ name, decision, include, exclude: [], require: [], precedence: 1 });
  const aud = await ensureApp(inspection, receipt, 'researcher', policy('allow', include, 'Invited researchers'), save);
  const operatorAud = await ensureApp(inspection, receipt, 'operator', policy('non_identity', [{ service_token: { token_id: id } }], 'Installation operator'), save);
  await ensureApp(inspection, receipt, 'public', policy('bypass', [{ everyone: {} }], 'Public and participant routes'), save);
  // A concurrent install can add a more-specific app after preflight. Never
  // report success or publish the audiences over another installation's paths.
  const observed = await inspectAccess(ctx, receipt.accountId, receipt.origin, receipt);
  assertAccessOwnership(observed);
  receipt.access = validateAccessSettings({ teamDomain: observed.teamDomain, aud, operatorAud });
  receipt.accessResources.invitations = invitations;
  save();
}

export async function bootstrapOwner(ctx, receipt, generatedToken) {
  const { email } = receipt.ownerBootstrap;
  const operatorFile = ctx.options['operator-token-file'] ?? receipt.operatorToken?.file;
  let operator = generatedToken;
  if (!operator) operator = operatorFile && (ctx.options['operator-token-file'] || existsSync(operatorFile))
    ? readTokenFile(operatorFile, ctx, '--operator-token-file') : process.env.OPERATOR_TOKEN;
  if (!operator) throw refuse('owner bootstrap needs the generated OPERATOR_TOKEN: supply its private --operator-token-file or OPERATOR_TOKEN in the environment');
  const headers = { authorization: 'Bearer ' + ctx.registry.add(validateSuppliedSecret('OPERATOR_TOKEN', operator)), 'content-type': 'application/json' };
  const serviceFile = ctx.options['service-token-file'] ?? receipt.accessResources?.serviceToken?.file;
  if (serviceFile && (ctx.options['service-token-file'] || existsSync(serviceFile))) {
    Object.assign(headers, readServiceFile(ctx, serviceFile));
  } else if (process.env.CF_ACCESS_CLIENT_ID || process.env.CF_ACCESS_CLIENT_SECRET) {
    Object.assign(headers, serviceHeaders(ctx, process.env));
  } else if (serviceFile) {
    throw refuse('owner bootstrap needs the saved service credentials; restore the private file or supply CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET');
  }

  let response, body;
  try {
    response = await fetch(new URL('/api/operator/bootstrap', receipt.origin), {
      method: 'POST', headers, body: JSON.stringify({ email }), redirect: 'manual', signal: AbortSignal.timeout(30_000),
    });
    body = await response.json();
  } catch { /* Do not disclose response or credential values. */ }
  if (response?.status === 200 && body?.status === 'created' && body.person && typeof body.person === 'object') return 'created';
  if (response?.status === 409 && body?.code === 'ALREADY_BOOTSTRAPPED') return 'already-bootstrapped';
  throw new InstallerError(`owner bootstrap did not confirm an owner (${response ? 'HTTP ' + response.status : 'no reply'}); check the operator credentials and run resume`);
}
