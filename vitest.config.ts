import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // Subprocess-driven suites (the hook payload adapter, the Cursor shim) spawn real
    // interpreters; allow 30 s on cold CI runners.
    testTimeout: 30_000,
  },
});
