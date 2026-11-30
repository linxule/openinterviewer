#!/usr/bin/env node
// Fails when a test mocks a module that does not exist. vi.mock() with a
// factory never loads its target, so after a module is deleted or moved the
// mock still registers and every assertion on it ("the provider was not
// called") passes without checking anything.
//
// Usage: node scripts/check-mock-targets.mjs [root]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const TEST_FILE = /\.(ts|tsx|mts|mjs)$/;
const MOCK_CALL = /\bvi\.(?:mock|doMock)\(\s*(['"`])([^'"`]+)\1/g;
const SOURCE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.tsx'];

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const declared = new Set([
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.devDependencies ?? {}),
]);
const builtins = new Set(builtinModules);

function testFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) testFiles(path, out);
    else if (TEST_FILE.test(entry)) out.push(path);
  }
  return out;
}

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

function sourceExists(base) {
  return SOURCE_SUFFIXES.some((suffix) => isFile(base + suffix));
}

function packageName(specifier) {
  const [first, second] = specifier.split('/');
  return specifier.startsWith('@') ? `${first}/${second}` : first;
}

function targetExists(specifier, fromFile) {
  if (specifier.startsWith('@/')) return sourceExists(join(root, 'src', specifier.slice(2)));
  if (specifier.startsWith('.')) return sourceExists(resolve(dirname(fromFile), specifier));
  if (specifier.startsWith('node:')) return builtins.has(specifier.slice(5));
  if (specifier.startsWith('cloudflare:')) return true;
  return builtins.has(specifier) || declared.has(packageName(specifier));
}

const testsDir = join(root, 'tests');
const missing = [];
for (const file of existsSync(testsDir) ? testFiles(testsDir) : []) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const match of line.matchAll(MOCK_CALL)) {
      if (!targetExists(match[2], file)) missing.push(`${relative(root, file)}:${index + 1}  ${match[2]}`);
    }
  });
}

if (missing.length > 0) {
  console.error(`Mocks of modules that do not exist (${missing.length}); their assertions check nothing:`);
  for (const entry of missing) console.error(`  ${entry}`);
  console.error('Delete the mock, or point the test at the module that now owns the behavior.');
  process.exit(1);
}
