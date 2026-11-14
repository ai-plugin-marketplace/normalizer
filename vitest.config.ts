import { defineConfig } from 'vitest/config';
import { liveHostTestExclusions } from './test/live-host-policy.js';

export default defineConfig({
  test: {
    globals: false,
    include: ['src/**/*.test.ts', 'evals/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', ...liveHostTestExclusions(process.env)],
    // Subprocess-driven suites (the hook payload adapter, the Cursor shim) spawn real
    // interpreters; allow 30 s on cold CI runners.
    testTimeout: 30_000,
  },
});
