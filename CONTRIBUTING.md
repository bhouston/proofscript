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
```

Use `pnpm format` and `pnpm lint:fix` to apply routine fixes.

For verifier changes, add a positive case and a counterexample that would pass if the new check were missing. Exercise unsupported input as well. For compiler changes, run the emitted JavaScript. For new [contract packs](contracts/README.md), link to the upstream specification and cover boundary values and failure cases.

CI checks packages with `pnpm pack --dry-run`. This repository has no automatic release or npm publishing step.
