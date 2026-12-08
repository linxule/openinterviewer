// Real local Worker/SQLite/alarm/Queue tests. Runs the production
// WorkspaceStore and Queue consumer in workerd via @cloudflare/vitest-plugin.
// Storage is isolated per test file; tests sharing a file reset deliberately.
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { release } from '../../scripts/release.cjs';

export default defineConfig({
  define: { OPENINTERVIEWER_RELEASE: JSON.stringify(release()) },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: fileURLToPath(new URL('../../cloudflare/test/wrangler.test.jsonc', import.meta.url)) },
      remoteBindings: false,
    }),
  ],
  test: {
    root: fileURLToPath(new URL('../..', import.meta.url)),
    include: ['tests/workers/**/*.test.ts'],
    testTimeout: 60_000,
    // Off: with the module cache on disk, the Workers pool sends each later
    // test file the whole cached import graph as one WebSocket message, which
    // passes workerd's 32 MiB limit and ends the runner (close code 1009).
    fsModuleCache: false,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../../src', import.meta.url)),
    },
  },
});
