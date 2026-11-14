import { defineConfig } from 'vitest/config';
import { liveTestExclusions } from './evals/test-policy.js';

export default defineConfig({
  test: {
    globals: false,
    include: ['src/**/*.test.ts', 'evals/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', ...liveTestExclusions(process.env['EVALS_LIVE'])],
    // Subprocess-driven suites (the hook payload adapter, the Cursor shim) spawn real
    // interpreters; allow 30 s on cold CI runners.
    testTimeout: 30_000,
  },
});
