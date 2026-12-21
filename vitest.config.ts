import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, 'submodules/**'],
    testTimeout: 60000,
    // Per-query solver budget for tests only; the product default stays 3 s
    // (10 s isolated). Shared CI runners can take several times longer than a
    // developer machine for the same binary64 proof (#214). Raising it past the
    // isolated default would slow tests whose queries are expected to time out.
    env: { RATTLESCRIPT_QUERY_TIMEOUT_MS: '10000' },
    // Keep Vitest's defaults (#214): one worker fewer than the CPU count, so
    // fixed wall-clock solver budgets are not starved, and per-file isolation.
    // The verifier shares one Z3 context per module instance; reusing it
    // across files makes solver time depend on which files ran before.
    coverage: {
      provider: 'v8',
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
      include: ['packages/{cli,core}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
