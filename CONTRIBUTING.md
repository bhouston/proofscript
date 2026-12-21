# Contributing

For tracked changes, start with a GitHub issue describing the behavior and a testable acceptance criterion. Branch from current `main` using a name like `feat/42-array-contracts`. Use Conventional Commits and include a link to the issue and the checks you ran in your pull request. Wait for green CI before merging.

Use the Node version in `.nvmrc` and the pnpm version in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm tsc
pnpm lint
pnpm exec oxfmt --check .
pnpm test --coverage
pnpm check:core
```

Use `pnpm format` and `pnpm lint:fix` to apply routine fixes.

For verifier changes, add a positive case and a counterexample that would pass if the new check were missing. Exercise unsupported input as well. For compiler changes, run the emitted JavaScript. For new [contract packs](packages/core/contracts/README.md), link to the upstream specification and cover boundary values and failure cases.

CI runs `pnpm package:check` to test the packed library and CLI together. See [Releasing](RELEASING.md) for the manual release workflow.

Run `pnpm check:core` to verify production helpers in `verified-*.js`. Arithmetic, typed window bounds, contract range checks and linear certificate helpers require checked linear certificates and load no trusted packs. The [report](https://github.com/bhouston/rattlescript/blob/main/scripts/check-core.ts) writes JSON and Markdown to `coverage/self/`. It counts top-level named functions with bodies, class methods and accessors in core and CLI. It excludes nested functions, arrow functions, constructors and declaration files. Proofs cover helper bodies under their input contracts. Callers remain outside those proofs.

The certificate checker participates in checking its own arithmetic. These proofs cover witness terms, coefficient limits, strict inequalities, conjunction sizes and pivot multipliers. Independent runtime and mutation tests exercise the checker separately. This leaves translation and the overall checker in the trusted base.

Binary64 budgets, hazard checks, array limits and float32 store rounding load the ES pack. The report lists the declarations referenced by each proof, including intrinsics such as `Math.fround` whose semantics are implemented by the verifier. These floating-point checks rely on the solver. Tests also compare stored values with a real `Float32Array`.

The Node pack models [performance.now()](https://nodejs.org/api/perf_hooks.html#performancenow) as a fresh, finite, nonnegative sample in milliseconds. Core passes the actual clock to the deadline and query helpers. The verifier assumes no ordering between reads, so the duration proof guarantees finiteness but allows negative differences. Filesystem operations, paths and process effects remain outside the model.

CLI exploration uses the ES pack to check budgets, seed validation, the unsigned generator step and shrinking decisions. Tests compare seeded sequences with the previous bitwise implementation. Neither the random distribution nor the behavior of user-provided fixtures is verified.

CI checks the names of verified functions, guarantees, explicit preconditions, numeric mode, certificate policy and trusted dependencies against `scripts/self-coverage.json`. After reviewing a deliberate change, run `pnpm exec tsx scripts/check-core.ts --update` and format the updated snapshot with `pnpm exec oxfmt scripts/self-coverage.json`.

## Documentation

Document public exports in [core](packages/core/src/index.ts) with JSDoc. The site builds the API reference directly from these declarations. Run `pnpm --filter @rattlescript/docs check:api` to check for missing API comments and invalid links.

Edit the guides in `packages/docs/docs/`. Run `pnpm docs:dev` for a local preview or `pnpm docs:build` to check links and build the production site. Both commands compile the CLI, export its OpenCLI document and generate the reference with clidoc. Restart the preview after editing command definitions in `packages/cli/src/commands/`.

The Pages workflow publishes the site from each published GitHub release tag. Set the repository’s Pages source to GitHub Actions and allow release tags in the `github-pages` environment. Run the workflow manually on a release tag to retry a deployment or on `main` to publish the current docs.

## Differential checks against Node

The default Vitest run generates four deterministic pairs of native and TypeScript programs in `tests/generated-differential.test.ts`. Each pair exercises guarded array reads and conversions in emitted JavaScript, then runtime contract helpers and bounded quantifiers in transpiled TypeScript. Add a new `Program` to `generate` with an exported `probe`, small inputs in increasing complexity order, an independent precondition and an independent expected result. Keep all execution bounded.

After `pnpm build`, run a larger sample locally or replay a single reported seed.

```sh
RATTLE_ROUNDS=50 pnpm exec vitest run tests/generated-differential.test.ts
RATTLE_SEED=191 RATTLE_ROUNDS=1 pnpm exec vitest run tests/generated-differential.test.ts
```

Unsupported, inconclusive and rejected programs fail the test separately from runtime mismatches. For a verified program that throws or returns an unexpected value, the harness keeps the first failing input in corpus order, the original source and executable module in `build/differential-*/`. CI uploads these directories as `differential-repros` on failure. Restore the directory under the checkout and run `node build/differential-<id>/replay.mjs` after building. The replay records the seed, expected and observed values and preserves aliases and signed zeros. This finite input search can expose false proofs but cannot establish soundness.
