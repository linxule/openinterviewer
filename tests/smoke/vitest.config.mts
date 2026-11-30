// Live-provider smoke config. Never part of `npm run check`; run explicitly
// with a single provider selected and only that provider's credential in the
// environment. See provider-provenance.smoke.test.ts.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { release } from '../../scripts/release.cjs';

export default defineConfig({
  define: { OPENINTERVIEWER_RELEASE: JSON.stringify(release()) },
  test: {
    root: fileURLToPath(new URL('../..', import.meta.url)),
    environment: 'node',
    include: ['tests/smoke/**/*.smoke.test.ts'],
    testTimeout: 150_000,
    hookTimeout: 30_000,
    // The smoke's only output is its metadata line. Vitest picks a minimal
    // reporter that hides passing tests' console output when it runs under a
    // coding agent, so pin the default one.
    reporters: ['default'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../../src', import.meta.url)),
    },
  },
});
