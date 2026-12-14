import { defineConfig } from 'vitest/config';

/** Needs `npm run build` first and python3. Drives the built TUI in a real pseudo-terminal. */
export default defineConfig({
  test: { include: ['test/e2e/**/*.test.ts'], environment: 'node', testTimeout: 30_000, fileParallelism: false },
});
