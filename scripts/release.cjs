// The release a build is made from: the package version and the commit, with
// `.dirty` when the working tree differs from that commit. Every bundler that
// compiles src/lib/release.ts defines OPENINTERVIEWER_RELEASE from this one
// function: next.config.js, the wrangler bundle in scripts/cloudflare/build.mjs,
// and each vitest config that runs source. A bundle without it fails when the
// Worker starts, not quietly at a turn.

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { version } = require('../package.json');

const ROOT = path.resolve(__dirname, '..');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function release() {
  const commit = git(['rev-parse', 'HEAD']);
  const dirty = git(['status', '--porcelain', '--untracked-files=normal']) !== '';
  return `${version}+${commit}${dirty ? '.dirty' : ''}`;
}

module.exports = { release };
