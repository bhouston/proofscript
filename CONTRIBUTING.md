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

For verifier changes, add a positive case and a counterexample that would pass if the new check were missing. Exercise unsupported input as well. For compiler changes, run the emitted JavaScript. For new [contract packs](packages/core/contracts/README.md), link to the upstream specification and cover boundary values and failure cases.

CI runs `pnpm package:check` to test the packed library and CLI together. See [Releasing](RELEASING.md) for the manual release workflow.

## Documentation

Edit the guides in `packages/docs/docs/`. Run `pnpm docs:dev` for a local preview or `pnpm docs:build` to check links and build the production site. Both commands compile the CLI, export its OpenCLI document and generate the reference with clidoc. Restart the preview after editing command definitions in `packages/cli/src/commands/`.

The Pages workflow publishes the site from each published GitHub release tag. Set the repository’s Pages source to GitHub Actions and allow release tags in the `github-pages` environment. Run the workflow manually on a release tag to retry a deployment or on `main` to publish the current docs.
