import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { JWT_SECRET: 'test-secret-test-secret-test-secret-123' },
    testTimeout: 30_000,
  },
});
