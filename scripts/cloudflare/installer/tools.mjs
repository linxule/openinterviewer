// External executables the installer drives: cf, git and the deploy
// script. Secrets only ever travel on stdin; argv and logs carry names.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { minimalEnv } from '../lib.mjs';
import { InstallerError } from './model.mjs';
import { DEPLOY_CALL_MS, CLI_CALL_MS } from './ownership.mjs';

// One environment allowlist for every cf the installer starts, its own
// calls and the one inside scripts/cloudflare/deploy.mjs: deploy.mjs gives
// cf minimalEnv() plus CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
// only, so the installer does the same. Otherwise preflight, queue creation
// and secret upload could succeed under settings the deploy never sees.
export const FORWARDED_ENV = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];

// Settings cf would honour but deploy.mjs does not forward. They are
// dropped for every call (and reported); a non-public compliance region is
// refused because dropping it silently targets the public API.
export const UNFORWARDED_ENV = [
  'CLOUDFLARE_COMPLIANCE_REGION',
  'XDG_CONFIG_HOME',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
];

export function unforwardedEnvironment(env = process.env) {
  return UNFORWARDED_ENV.filter((name) => env[name] !== undefined && env[name] !== '');
}

/** Environment for every cf/deploy child: minimalEnv + FORWARDED_ENV, account pinned when known. */
export function toolEnv({ accountId } = {}) {
  const env = minimalEnv();
  for (const name of FORWARDED_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  if (accountId) env.CLOUDFLARE_ACCOUNT_ID = accountId;
  return env;
}

const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');

/**
 * Run an executable (a `.mjs`/`.js` path runs under this Node binary).
 * Never rejects on a non-zero exit; returns { code, stdout, stderr }.
 */
export function execTool(executable, args, { cwd, env, input, timeoutMs = CLI_CALL_MS, tee = null } = {}) {
  const script = /\.(?:mjs|cjs|js)$/.test(executable);
  const command = script ? process.execPath : executable;
  const argv = script ? [executable, ...args] : args;
  return new Promise((resolve, reject) => {
    // cf bulk-edit accepts a filename, not stdin. A POSIX pipe makes
    // /dev/stdin readable as a file on Linux too (Node pipes are sockets).
    const useStdinFile = args.includes('/dev/stdin');
    const child = spawn(useStdinFile ? 'sh' : command, useStdinFile ? ['-c', 'cat | "$@"', 'cf-stdin', command, ...argv] : argv, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      tee?.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      tee?.write(chunk);
    });
    child.on('error', (error) => {
      reject(new InstallerError(`could not run ${path.basename(executable)}: ${error.code ?? error.message}`));
    });
    child.on('close', (code, signal) => {
      resolve({ code: code ?? (signal ? 128 : 1), stdout: stripAnsi(stdout), stderr: stripAnsi(stderr) });
    });
    child.stdin.on('error', () => {
      // The child may exit before reading stdin; the exit code reports it.
    });
    child.stdin.end(input ?? '');
  });
}

function tail(text, lines = 12) {
  return text.trim().split('\n').slice(-lines).map((line) => `    ${line}`).join('\n');
}

function commandFailure(label, result, hints = []) {
  const output = tail(`${result.stdout}\n${result.stderr}`);
  return new InstallerError(`${label} failed (exit ${result.code})${output ? `:\n${output}` : ''}`, { hints });
}

/** The JSON document cf printed, skipping any warning lines before it. */
function firstJson(text, open) {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trimStart().startsWith(open)) continue;
    try {
      return JSON.parse(lines.slice(index).join('\n'));
    } catch {
      // Not the document; keep looking.
    }
  }
  return undefined;
}

const WORKER_NOT_FOUND = /\[code: 10007\]|\[code: 10090\]|This Worker does not exist|Worker ".+" not found|script_not_found/i;
const NAME_TAKEN = /\[code: 11009\]|already taken|already exists/i;

export class CloudflareCli {
  constructor({ executable, cwd }) {
    if (!existsSync(executable)) {
      throw new InstallerError(`cf not found at ${executable}`, { hints: ['Run npm ci, or pass --cf <path>.'] });
    }
    this.executable = executable;
    this.cwd = cwd;
    this.accountId = null;
  }

  useAccount(accountId) {
    this.accountId = accountId;
  }

  run(args, { input } = {}) {
    return execTool(this.executable, args, { cwd: this.cwd, env: toolEnv({ accountId: this.accountId }), input });
  }

  async whoami() {
    const result = await this.run(['auth', 'whoami', '--json']);
    const body = firstJson(result.stdout, '{');
    if (result.code !== 0 || !body?.authenticated) {
      throw new InstallerError('cf is not authenticated', {
        hints: ['Run node_modules/.bin/cf auth login, or export CLOUDFLARE_API_TOKEN for an API token with Workers permissions.'],
      });
    }
    const accounts = Array.isArray(body.accounts)
      ? body.accounts.filter((account) => typeof account?.id === 'string').map(({ id, name }) => ({ id, name: String(name ?? '') }))
      : [];
    return { authType: String(body.authSource ?? ''), accounts };
  }

  /** Every queue in the account (all pages) as name → { id, created_on, ... }. */
  async listQueues() {
    const rows = new Map();
    for (let page = 1; page <= 100; page += 1) {
      const result = await this.run(['queues', 'list', '--page', String(page)]);
      if (result.code !== 0) throw commandFailure('cf queues list', result);
      const pageRows = firstJson(result.stdout, '[');
      if (!Array.isArray(pageRows)) throw new InstallerError('cf queues list returned unexpected output');
      const before = rows.size;
      for (const row of pageRows) {
        if (!row.queue_name || !row.queue_id) throw new InstallerError('cf queues list returned an incomplete queue');
        rows.set(row.queue_name, { id: row.queue_id, created_on: row.created_on });
      }
      if (pageRows.length === 0 || rows.size === before) return rows;
    }
    throw new InstallerError('cf queues list did not terminate after 100 pages');
  }

  /** Never throws on a failed create: the caller re-lists and decides. */
  async createQueue(name) {
    const result = await this.run(['queues', 'create', '--queue-name', name]);
    const output = `${result.stdout}\n${result.stderr}`;
    return {
      ok: result.code === 0,
      nameTaken: result.code !== 0 && NAME_TAKEN.test(output),
      error: result.code === 0 ? null : commandFailure(`cf queues create ${name}`, result, ['Run resume to continue.']),
    };
  }

  /** The Worker's deployments (oldest first), or null when the Worker does not exist. */
  async deployments(worker) {
    const result = await this.run(['workers', 'deployments', 'list', '--worker', worker]);
    if (result.code !== 0) {
      if (WORKER_NOT_FOUND.test(`${result.stdout}\n${result.stderr}`)) return null;
      throw commandFailure(`cf workers deployments list --worker ${worker}`, result);
    }
    const body = firstJson(result.stdout, '{')?.deployments;
    if (!Array.isArray(body)) throw new InstallerError('cf workers deployments list returned unexpected output');
    return body;
  }

  async workerExists(worker) {
    return (await this.deployments(worker)) !== null;
  }

  /** Secret names bound to the Worker, or null when the Worker does not exist. */
  async secretNames(worker) {
    const args = ['workers', 'secrets', 'list', '--worker', worker];
    const result = await this.run(args);
    if (result.code !== 0) {
      if (WORKER_NOT_FOUND.test(`${result.stdout}\n${result.stderr}`)) return null;
      throw commandFailure(`cf workers secrets list --worker ${worker}`, result);
    }
    const body = firstJson(result.stdout, '[');
    if (!Array.isArray(body)) throw new InstallerError('cf workers secrets list returned unexpected output');
    return new Set(body.map((entry) => entry?.name).filter((name) => typeof name === 'string'));
  }

  /** Bulk merge-patch: values stay on a pipe, never in argv or a file. */
  async putSecrets(worker, values) {
    const secrets = Object.fromEntries(Object.entries(values).map(([name, text]) => [name, { name, type: 'secret_text', text }]));
    const args = ['workers', 'secrets', 'bulk-edit', '--worker', worker, '--file', '/dev/stdin'];
    const result = await this.run(args, { input: JSON.stringify({ secrets }) });
    if (result.code !== 0) throw new InstallerError(`cf workers secrets bulk-edit failed for ${worker} (exit ${result.code})`);
  }
}

/** Same rule as lib.mjs gitState(): untracked, non-ignored files make the checkout dirty. */
export async function gitState(executable, cwd) {
  const env = minimalEnv();
  const head = await execTool(executable, ['rev-parse', 'HEAD'], { cwd, env });
  if (head.code !== 0) throw new InstallerError('git rev-parse HEAD failed; run setup from a git checkout');
  const status = await execTool(executable, ['status', '--porcelain', '--untracked-files=normal'], { cwd, env });
  if (status.code !== 0) throw new InstallerError('git status failed');
  return { commit: head.stdout.trim(), dirty: status.stdout.trim().length > 0 };
}

/**
 * Run the checked-in deploy script (or a substitute) for one installation
 * config. Output is streamed to stderr for the operator and returned. The
 * environment is the same allowlist the installer's own cf calls get.
 * `bootstrap` passes --bootstrap, without which deploy.mjs refuses a config
 * whose WORKSPACE_BOOTSTRAP is set.
 */
export async function runDeploy({ script, configPath, artifactDir, cwd, accountId, bootstrap = false }) {
  const args = ['--install', configPath, '--confirm'];
  if (bootstrap) args.push('--bootstrap');
  if (artifactDir) args.push('--artifact', artifactDir);
  return execTool(script, args, {
    cwd,
    env: toolEnv({ accountId }),
    timeoutMs: DEPLOY_CALL_MS,
    tee: process.stderr,
  });
}
