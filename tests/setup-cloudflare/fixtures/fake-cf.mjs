#!/usr/bin/env node
// Synthetic Cloudflare CLI. Record argv, environment names and value digests;
// accept secret values only through the input pipe.
import { appendFileSync, readFileSync } from 'node:fs';
import { digest, invocation, readState, takeFailure, writeState } from './fake-state.mjs';

const argv = process.argv.slice(2);
const state = readState();
state.invocations.push(invocation('cf', argv));

function finish(code, { stdout = '', stderr = '' } = {}) {
  writeState(state);
  if (stdout) process.stdout.write(stdout.endsWith('\n') ? stdout : `${stdout}\n`);
  if (stderr) process.stderr.write(stderr.endsWith('\n') ? stderr : `${stderr}\n`);
  process.exit(code);
}

// Global flags every cf command accepts, then each command's own
// (cf 4.136.3 --help). Booleans take no value.
const commands = [
  ['auth whoami', 'whoami', ['--json']],
  ['queues list', 'queues list', ['--page']],
  ['queues create', 'queues create', ['--queue-name']],
  ['workers deployments list', 'deployments list', ['--worker']],
  ['workers secrets list', 'secret list', ['--worker']],
  ['workers secrets bulk-edit', 'secret bulk', ['--worker', '--file']],
];
const match = commands.find(([prefix]) => argv.join(' ').startsWith(prefix + ' '));
if (!match) finish(1, { stderr: 'unknown cf command' });
const [prefix, command, allowed] = match;
const flags = new Map();
for (let i = prefix.split(' ').length; i < argv.length; i++) {
  const name = argv[i];
  if (!allowed.includes(name)) finish(1, { stderr: 'unsupported option ' + name });
  flags.set(name, name === '--json' ? true : argv[++i]);
}
const flag = (name) => flags.get(name);

function apiError(path, message, code) {
  return `\n✘ [ERROR] A request to the Cloudflare API (${path}) failed.\n\n  ${message} [code: ${code}]\n`;
}

// cf getActiveAccountId(): config account_id, then CLOUDFLARE_ACCOUNT_ID,
// then the only account.
function accountId() {
  const chosen = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (chosen) {
    if (!state.accounts.some((account) => account.id === chosen)) finish(1, { stderr: apiError('/accounts', 'Authentication error', 10000) });
    return chosen;
  }
  if (state.accounts.length !== 1) {
    finish(1, { stderr: '✘ [ERROR] More than one account available but unable to select one in non-interactive mode.' });
  }
  return state.accounts[0].id;
}

function failure(command, target) {
  const when = takeFailure(state, command, target);
  if (when === 'before') finish(1, { stderr: apiError('/injected', `injected failure before ${command}`, 99999) });
  return when;
}

switch (command) {
  case 'whoami': {
    failure('whoami');
    if (!state.loggedIn) finish(1, { stdout: JSON.stringify({ authenticated: false }) });
    finish(0, {
      stdout: JSON.stringify({ authenticated: true, authSource: 'oauth', email: 'operator@example.invalid', accounts: state.accounts, tokenPermissions: [] }, null, 2),
    });
    break;
  }
  case 'queues list': {
    accountId();
    failure('queues list');
    const page = Number(flag('--page') ?? 1);
    const names = Object.keys(state.queues).sort();
    const slice = names.slice((page - 1) * state.queuePageSize, page * state.queuePageSize);
    const rows = slice.map((name) => ({
      queue_id: state.queues[name].id,
      queue_name: name,
      created_on: state.queues[name].createdAt,
      modified_on: state.queues[name].createdAt,
      producers: '0',
      consumers: '0',
    }));
    finish(0, { stdout: JSON.stringify(rows) });
    break;
  }
  case 'queues create': {
    const account = accountId();
    const name = flag('--queue-name');
    const when = failure('queues create', name);
    if (when === 'race') state.queues[name] ??= { id: 'foreign-race-queue', createdAt: new Date().toISOString(), foreign: true };
    if (state.queues[name]) finish(1, { stderr: apiError(`/accounts/${account}/queues`, 'Queue name already taken', 11009) });
    state.queues[name] = { id: digest(name).slice(0, 32), createdAt: new Date().toISOString() };
    state.queueCreates.push(name);
    if (when === 'after') finish(1, { stderr: apiError(`/accounts/${account}/queues`, 'injected failure after queues create', 99999) });
    finish(0, { stdout: `🌀 Creating queue '${name}'\n✅ Created queue '${name}'` });
    break;
  }
  case 'deployments list': {
    const account = accountId();
    const name = flag('--worker');
    failure('deployments list', name);
    const worker = state.workers[name];
    if (!worker) {
      finish(1, { stderr: apiError(`/accounts/${account}/workers/scripts/${name}/deployments`, 'This Worker does not exist on your account.', 10007) });
    }
    // Raw API deployments, oldest first (versionsDeploymentsListHandler --json).
    const deployments = worker.deployments.map((entry, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      source: 'cf',
      strategy: 'percentage',
      author_email: 'operator@example.invalid',
      annotations: { 'workers/triggered_by': entry.triggeredBy ?? 'upload', ...(entry.message ? { 'workers/message': entry.message } : {}) },
      versions: [{ version_id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`, percentage: 100 }],
      created_on: entry.at,
    }));
    finish(0, { stdout: JSON.stringify({ deployments }) });
    break;
  }
  case 'secret list': {
    accountId();
    const name = flag('--worker');
    failure('secret list', name);
    const worker = state.workers[name];
    if (!worker) finish(1, { stderr: `✘ [ERROR] Worker "${name}" not found.\n\nIf this is a new Worker, run \`cf deploy\` first to create it.` });
    finish(0, { stdout: JSON.stringify(Object.keys(worker.secrets).sort().map((secret) => ({ name: secret, type: 'secret_text' })), null, '  ') });
    break;
  }
  case 'secret bulk': {
    accountId();
    const name = flag('--worker');
    const input = readFileSync(flag('--file'), 'utf8');
    const when = failure('secret bulk', name);
    let content;
    try {
      content = Object.fromEntries(Object.entries(JSON.parse(input).secrets).map(([key, value]) => {
        if (value.name !== key || value.type !== 'secret_text' || typeof value.text !== 'string') throw new Error();
        return [key, value.text];
      }));
    } catch {
      finish(1, { stderr: 'invalid secret patch' });
    }
    state.workers[name] ??= { draft: true, secrets: {}, deployments: [], vars: {} };
    const worker = state.workers[name];
    for (const [key, value] of Object.entries(content)) worker.secrets[key] = digest(value);
    // A secret change on a deployed Worker deploys a new version (Cloudflare
    // secrets documentation); modelled as a deployment without a message.
    if (!worker.draft && worker.deployments.length > 0) worker.deployments.push({ at: new Date().toISOString(), triggeredBy: 'secret' });
    state.secretBulkCalls.push({ worker: name, names: Object.keys(content).sort(), at: new Date().toISOString() });
    if (process.env.FAKE_CF_CAPTURE) appendFileSync(process.env.FAKE_CF_CAPTURE, `${JSON.stringify(content)}\n`);
    if (when === 'after') finish(1, { stderr: '🚨 Secrets failed to upload (injected lost reply)' });
    finish(0, { stdout: [`🌀 Processing the secrets for the Worker "${name}"`, ...Object.keys(content).map((key) => `✨ Successfully created secret for key: ${key}`)].join('\n') });
    break;
  }
  default:
    finish(1, { stderr: `fake cf: unsupported command ${JSON.stringify(argv)}` });
}
