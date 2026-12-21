import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, 'submodules/**'],
    testTimeout: 30000,
    // Keep Vitest's default of one worker fewer than the CPU count. Solver
    // queries have fixed wall-clock budgets, and a worker per CPU starves them
    // on small CI runners (#214).
    isolate: false,
    coverage: {
      provider: 'v8',
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
      include: ['packages/{cli,core}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
