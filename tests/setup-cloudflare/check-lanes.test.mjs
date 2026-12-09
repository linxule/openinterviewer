// check:cloudflare lane environments and the test runtimes' compatibility
// settings. check.mjs runs from a copy in a temporary git
// repository with a recording `npm` first on PATH, so no lane really runs.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { credentialNames } from '../../scripts/cloudflare/credential-env.mjs';
import { ROOT, readJsonc, sha256Tree } from '../../scripts/cloudflare/lib.mjs';

function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A committed copy of check.mjs and its imports, with a built-artifact manifest for HEAD. */
function checkCheckout(t, { failDevelopmentAudit = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oi-check-lanes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  for (const name of ['check.mjs', 'lib.mjs', 'credential-env.mjs', 'audit-toolchain.mjs', 'audit-exceptions.json']) {
    mkdirSync(path.join(repo, 'scripts', 'cloudflare'), { recursive: true });
    copyFileSync(path.join(ROOT, 'scripts', 'cloudflare', name), path.join(repo, 'scripts', 'cloudflare', name));
  }
  write(path.join(repo, '.gitignore'), 'dist\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
  });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'fixture');
  const commit = git('rev-parse', 'HEAD').trim();
  const artifact = path.join(repo, 'dist', 'cloudflare', 'artifact');
  write(path.join(artifact, 'worker', 'worker.js'), 'export default {};\n');
  write(path.join(artifact, 'manifest.json'), JSON.stringify({
    source: { commit, dirty: false },
    artifact: { workerSha256: sha256Tree(path.join(artifact, 'worker')).sha256, assetsSha256: 'fixture' },
  }));
  // The recording npm: every lane's argv and complete environment. The audit
  // fixture can report a development-only finding while production stays clean.
  const log = path.join(dir, 'lanes.ndjson');
  write(path.join(dir, 'record-lane.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env }) + '\\n');`,
    "const explicitlyIncluded = process.argv.includes('--include=dev');",
    "const omitted = process.argv.includes('--omit=dev') || process.env.NODE_ENV === 'production' || (process.env.npm_config_omit ?? '').split(/[\\s,]+/).includes('dev');",
    `if (${JSON.stringify(failDevelopmentAudit)} && process.argv[2] === 'audit' && (explicitlyIncluded || !omitted)) process.exitCode = 1;`,
    '',
  ].join('\n'));
  write(path.join(dir, 'bin', 'npm'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(dir, 'record-lane.mjs'))} "$@"\n`);
  chmodSync(path.join(dir, 'bin', 'npm'), 0o755);
  return {
    dir,
    repo,
    lanes: () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)),
    receipt: () => JSON.parse(readFileSync(path.join(artifact, 'receipt.json'), 'utf8')),
  };
}

const PLANTED = {
  CLOUDFLARE_API_TOKEN: 'cf-planted-token-value-3b9e',
  CLAUDE_CODE_MESSAGING_TOKEN: 'messaging-planted-value-81aa',
  OPENAI_API_KEY: 'sk-planted-provider-value-5c20',
};

for (const [label, ambient] of [
  ['default environment', {}],
  ['NODE_ENV=production', { NODE_ENV: 'production' }],
  ['npm_config_omit=dev', { npm_config_omit: 'dev' }],
  ['both production and omit settings', { NODE_ENV: 'production', npm_config_omit: 'dev' }],
]) {
  test(`a development-only security finding fails the release receipt even when the production audit passes: ${label}`, (t) => {
    const box = checkCheckout(t, { failDevelopmentAudit: true });
    const run = spawnSync(process.execPath, ['scripts/cloudflare/check.mjs', '--skip-build', '--only', 'audit-production,audit-toolchain'], {
      cwd: box.repo,
      env: {
        PATH: `${path.join(box.dir, 'bin')}${path.delimiter}${process.env.PATH}`,
        HOME: box.dir,
        TMPDIR: os.tmpdir(),
        GIT_CONFIG_NOSYSTEM: '1',
        ...ambient,
      },
      encoding: 'utf8',
    });
    assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
    const receipt = box.receipt();
    assert.equal(receipt.status, 'failed');
    assert.deepEqual(receipt.lanes.map((lane) => [lane.lane, lane.exitCode]), [
      ['audit-production', 0], ['audit-toolchain', 1],
    ]);
  });
}

test('check:cloudflare runs every lane without credential-like variables, names them once, and keeps what lanes need', (t) => {
  const box = checkCheckout(t);
  const kept = {
    PATH: `${path.join(box.dir, 'bin')}${path.delimiter}${process.env.PATH}`,
    HOME: box.dir,
    TMPDIR: os.tmpdir(),
    CI: 'true',
    LANG: 'en_US.UTF-8',
    PLAYWRIGHT_BROWSERS_PATH: path.join(box.dir, 'browsers'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const lanes = ['setup-checker', 'installer', 'workers-runtime', 'cloudflare-browser'];
  const run = spawnSync(process.execPath, ['scripts/cloudflare/check.mjs', '--skip-build', '--only', lanes.join(',')], {
    cwd: box.repo,
    env: { ...kept, ...PLANTED },
    encoding: 'utf8',
  });
  const output = `${run.stdout}\n${run.stderr}`;
  // A partial (--only) run never writes a passing receipt.
  assert.equal(run.status, 1, output);
  assert.equal(box.receipt().status, 'partial');
  assert.deepEqual(box.receipt().lanes.map((lane) => [lane.lane, lane.exitCode]), lanes.map((name) => [name, 0]));

  const notice = 'Lanes run without credential-like environment variables; removed (names only): CLAUDE_CODE_MESSAGING_TOKEN, CLOUDFLARE_API_TOKEN, OPENAI_API_KEY';
  assert.equal(output.split(notice).length - 1, 1, `the removed names are printed exactly once:\n${output}`);

  const recorded = box.lanes();
  assert.deepEqual(recorded.map((lane) => lane.argv.join(' ')), [
    'run test:setup',
    'run test:setup:cloudflare',
    'run test:cloudflare',
    'run test:e2e:cloudflare',
  ]);
  for (const [index, lane] of recorded.entries()) {
    for (const name of Object.keys(PLANTED)) assert.equal(Object.hasOwn(lane.env, name), false, `${lanes[index]} received ${name}`);
    const text = JSON.stringify(lane.env);
    for (const value of [...Object.values(PLANTED)]) assert.equal(text.includes(value), false, `${lanes[index]} received a scrubbed value`);
    for (const name of ['PATH', 'HOME', 'TMPDIR', 'CI', 'LANG', 'PLAYWRIGHT_BROWSERS_PATH']) {
      assert.equal(lane.env[name], kept[name], `${lanes[index]} keeps ${name}`);
    }
  }
  for (const value of Object.values(PLANTED)) assert.equal(output.includes(value), false, 'the check printed a value');

  // No lane is given a credential of its own.
  for (const [index, lane] of recorded.entries()) assert.deepEqual(credentialNames(lane.env), [], lanes[index]);
});

test('the release check lists exactly the lanes of the one deployment shape', () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'cloudflare', 'check.mjs'), '--list'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split('\n'), [
    'sync-artifacts+lint+typecheck+unit: npm run check',
    'setup-checker: npm run test:setup',
    'installer: npm run test:setup:cloudflare',
    'audit-production: npm audit --omit=dev --audit-level=high',
    'audit-toolchain: node scripts/cloudflare/audit-toolchain.mjs',
    'diff-check: git diff --check',
    'workers-runtime: npm run test:cloudflare',
    'worker-import-boundary: node scripts/cloudflare/check-import-boundary.mjs',
    'cloudflare-artifact: npm run test:cloudflare:artifact',
    'cloudflare-restart: npm run test:cloudflare:restart',
    'cloudflare-browser: npm run test:e2e:cloudflare',
  ]);
  // Every npm-script lane names a script that exists.
  const scripts = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  for (const line of run.stdout.trim().split('\n')) {
    const script = /: npm run (\S+)$/.exec(line)?.[1];
    if (script) assert.ok(Object.hasOwn(scripts, script), script);
  }
});

test('every local Worker runtime uses the production compatibility date and flags', async () => {
  const production = readJsonc(path.join(ROOT, 'wrangler.jsonc'));
  assert.ok(production.compatibility_flags.includes('global_fetch_strictly_public'));
  const { default: runtime } = await import('../../cloudflare/test/cloudflare.config.ts');
  assert.equal(runtime.worker.compatibilityDate, production.compatibility_date);
  assert.deepEqual(runtime.worker.compatibilityFlags, production.compatibility_flags);
  const artifact = readJsonc(path.join(ROOT, 'cloudflare/test/wrangler.artifact.jsonc'));
  assert.equal(artifact.compatibility_date, production.compatibility_date);
  assert.deepEqual(artifact.compatibility_flags, production.compatibility_flags);
});
