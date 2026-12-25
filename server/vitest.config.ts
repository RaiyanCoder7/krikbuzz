import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      JWT_SECRET: 'test-secret-test-secret-test-secret-123',
      // Tests must never call a real LLM: it is slow, costs quota and makes timing-based tests flaky.
      // (dotenv does not override variables that are already set, even to an empty string.)
      LLM_PROVIDER: '',
      LLM_API_KEY: '',
    },
    testTimeout: 30_000,
  },
});