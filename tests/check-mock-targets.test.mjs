// Negative control for scripts/check-mock-targets.mjs: the check must fail on
// a mock whose target is gone, and pass when every target resolves.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/check-mock-targets.mjs');

function runOn(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'mock-targets-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Built at run time so this file holds no literal mock call for the check to read.
const mockOf = (target, method = 'mock') => `vi.${method}('${target}', () => ({}));`;

const MANIFEST = JSON.stringify({ dependencies: { next: '1.0.0' }, devDependencies: { '@scope/tool': '1.0.0' } });

test('passes when every mocked module resolves', () => {
  const result = runOn({
    'package.json': MANIFEST,
    'src/lib/store.ts': 'export const store = 1;\n',
    'src/lib/kit/index.ts': 'export const kit = 1;\n',
    'tests/unit/helper.ts': 'export const helper = 1;\n',
    'tests/unit/a.test.ts': [
      mockOf('@/lib/store'),
      mockOf('@/lib/kit'),
      mockOf('./helper'),
      mockOf('next/navigation'),
      mockOf('@scope/tool/sub'),
      mockOf('node:fs', 'doMock'),
    ].join('\n'),
  });
  assert.equal(result.status, 0, result.stderr);
});

test('fails on a mock of a deleted source module, naming the file and line', () => {
  const result = runOn({
    'package.json': MANIFEST,
    'tests/unit/a.test.ts': `\n${mockOf('@/lib/deleted')}\n`,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tests\/unit\/a\.test\.ts:2 {2}@\/lib\/deleted/);
});

test('fails on a mock of a package that is not a declared dependency', () => {
  const result = runOn({
    'package.json': MANIFEST,
    'tests/unit/a.test.ts': mockOf('framer-motion'),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /framer-motion/);
});

test('fails on a relative mock that no longer resolves', () => {
  const result = runOn({
    'package.json': MANIFEST,
    'tests/unit/a.test.ts': mockOf('../helpers/gone', 'doMock'),
  });
  assert.equal(result.status, 1);
});
