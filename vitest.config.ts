import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      thresholds: { statements: 80, branches: 75, functions: 85, lines: 85 },
      include: ['src/**/*.ts'],
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
