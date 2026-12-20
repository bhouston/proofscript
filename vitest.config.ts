import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, 'submodules/**'],
    testTimeout: 30000,
    // Concurrent Z3 instances compete for CPU against a wall-clock query timeout.
    maxWorkers: 2,
    coverage: {
      provider: 'v8',
      thresholds: { statements: 80, branches: 75, functions: 85, lines: 85 },
      include: ['packages/{cli,core}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
