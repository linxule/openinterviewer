// The interview evaluation (tests/eval/run.eval.ts). Never part of `npm run
// check` or any lane: `npm run eval` with EVAL_INTERVIEWER set makes paid
// calls only with EVAL_GO=1; EVAL_DRY=1 runs the scripted models for free.
// The harness itself is tested in `npm run check` by tests/eval/harness.test.ts.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { release } from '../../scripts/release.cjs';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  define: { OPENINTERVIEWER_RELEASE: JSON.stringify(release()) },
  test: {
    environment: 'node',
    include: ['tests/eval/run.eval.ts'],
    testTimeout: 3_600_000,
    // The run's output is its printed plan and summary; pin the reporter that shows it.
    reporters: ['default'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../../src', import.meta.url)),
    },
  },
});
