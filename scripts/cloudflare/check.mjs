#!/usr/bin/env node
// check:cloudflare: the combined local release check for one built artifact.
// Runs every lane against the current clean commit and the artifact in
// dist/cloudflare/artifact, then writes dist/cloudflare/artifact/receipt.json.
// deploy:cloudflare refuses to upload an artifact without a passing receipt
// for the same commit and bundle.
//
// Usage: node scripts/cloudflare/check.mjs [--skip-build] [--only <lane,...>] [--list]
// The browser lane needs Playwright browsers; a failing prerequisite fails
// the check rather than being skipped. Every lane (and the build) runs
// without credential-like environment variables (credential-env.mjs); their
// names are printed once.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withoutCredentials } from './credential-env.mjs';
import { ROOT, fail, gitState, run, sha256Tree } from './lib.mjs';

const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const only = args.includes('--only') ? new Set(args[args.indexOf('--only') + 1].split(',')) : null;

// Order matters only for speed of feedback; every lane must pass.
const LANES = [
  { name: 'sync-artifacts+lint+typecheck+unit', cmd: ['npm', 'run', 'check'] },
  { name: 'setup-checker', cmd: ['npm', 'run', 'test:setup'] },
  { name: 'installer', cmd: ['npm', 'run', 'test:setup:cloudflare'] },
  { name: 'audit-production', cmd: ['npm', 'audit', '--omit=dev', '--audit-level=high'] },
  // High and critical development advisories block, except dated entries in audit-exceptions.json.
  { name: 'audit-toolchain', cmd: ['node', 'scripts/cloudflare/audit-toolchain.mjs'] },
  { name: 'diff-check', cmd: ['git', 'diff', '--check'] },
  { name: 'workers-runtime', cmd: ['npm', 'run', 'test:cloudflare'] },
  { name: 'worker-import-boundary', cmd: ['node', 'scripts/cloudflare/check-import-boundary.mjs'] },
  { name: 'cloudflare-artifact', cmd: ['npm', 'run', 'test:cloudflare:artifact'], needsArtifact: true },
  { name: 'cloudflare-restart', cmd: ['npm', 'run', 'test:cloudflare:restart'], needsArtifact: true },
  { name: 'cloudflare-browser', cmd: ['npm', 'run', 'test:e2e:cloudflare'], needsArtifact: true },
];

if (args.includes('--list')) {
  for (const lane of LANES) console.log(`${lane.name}: ${lane.cmd.join(' ')}`);
  process.exit(0);
}

const git = gitState();
if (git.dirty) fail('check:cloudflare requires a clean checkout: commit, stash (git stash -u) or remove uncommitted and untracked files first');

// Lanes keep what they need (PATH, HOME, TMPDIR, CI, locale, PLAYWRIGHT_*)
// and never need a credential.
const { env: laneBase, removed } = withoutCredentials(process.env);
if (removed.length > 0) {
  console.log(`• Lanes run without credential-like environment variables; removed (names only): ${removed.join(', ')}`);
}

if (!skipBuild) {
  console.log('• Building the artifact');
  await run('node', ['scripts/cloudflare/build.mjs'], { env: laneBase });
}
const artifactDir = path.join(ROOT, 'dist', 'cloudflare', 'artifact');
const manifestPath = path.join(artifactDir, 'manifest.json');
if (!existsSync(manifestPath)) fail('no artifact; run npm run build:cloudflare');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (manifest.source.commit !== git.commit || manifest.source.dirty) {
  fail('artifact was not built from the current clean commit; rebuild without --skip-build');
}
const worker = sha256Tree(path.join(artifactDir, 'worker'));
if (worker.sha256 !== manifest.artifact.workerSha256) fail('artifact bundle differs from its manifest');

const results = [];
let failed = false;
for (const lane of LANES) {
  if (only && !only.has(lane.name)) continue;
  const started = Date.now();
  console.log(`\n• ${lane.name}: ${lane.cmd.join(' ')}`);
  try {
    await run(lane.cmd[0], lane.cmd.slice(1), { env: { ...laneBase, ...(lane.env ?? {}) } });
    results.push({ lane: lane.name, command: lane.cmd.join(' '), exitCode: 0, durationMs: Date.now() - started });
  } catch (error) {
    failed = true;
    results.push({ lane: lane.name, command: lane.cmd.join(' '), exitCode: error.code ?? 1, durationMs: Date.now() - started });
    console.error(`✗ ${lane.name} failed`);
  }
}

const after = gitState();
if (after.commit !== git.commit || after.dirty) {
  failed = true;
  console.error('✗ the checkout changed while checks ran');
}

const receipt = {
  formatVersion: 1,
  status: failed || only ? (failed ? 'failed' : 'partial') : 'passed',
  checkedAt: new Date().toISOString(),
  source: { commit: git.commit },
  artifact: { workerSha256: manifest.artifact.workerSha256, assetsSha256: manifest.artifact.assetsSha256 },
  lanes: results,
};
writeFileSync(path.join(artifactDir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`\n${receipt.status === 'passed' ? '✓' : '✗'} release check ${receipt.status}: ${results.filter((r) => r.exitCode === 0).length}/${results.length} lanes passed`);
process.exit(receipt.status === 'passed' ? 0 : 1);
