import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.js'],
    testTimeout: 15000,
    pool: 'threads',
    // Integration suites share one MongoDB/Redis backend and the demo match,
    // so run test files sequentially to avoid simulation/prediction races.
    fileParallelism: false,
  },
});
