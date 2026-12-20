# Releasing RattleScript

Merging to `main` runs CI. A maintainer starts a release manually. The public packages `@rattlescript/core` and `@rattlescript/cli` share a version. The workspace root and `@rattlescript/docs` stay private.

## Before the first release

Confirm ownership of the `@rattlescript` npm scope and publishing access for both packages. If npm requires an existing package before trusted publishing can be configured, bootstrap both packages at a version below the first planned release, core first. See the [pnpm release plugin’s setup instructions](https://github.com/anolilab/semantic-release/tree/main/packages/semantic-release-pnpm).

Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for each package. Use GitHub Actions, owner `bhouston`, repository `rattlescript`, workflow `release.yml` and environment `npm`. Configure the GitHub `npm` environment for releases from `main`. The workflow uses OIDC and needs no stored npm token.

## Validate and publish

Run `pnpm test:release` to check version selection and publish order. Run `pnpm package:check` to build, pack and install the library and CLI in a temporary project. Neither command publishes.

```sh
gh workflow run release.yml --ref main -f dry_run=true
```

Review the preview, including the proposed version. With no prior release tag, semantic-release starts at 1.0.0. Subsequent releases use Conventional Commits since the last `v*` tag. Fixes and performance changes select a patch, features select a minor, and breaking changes select a major. The largest change wins.

```sh
gh workflow run release.yml --ref main
```

The workflow reruns CI and checks that `main` still points to the selected commit. It publishes core first, then the CLI with an exact dependency on the matching core version. GitHub receives a version tag, release notes and both tarballs. The source manifests retain development versions.

A successful release calls the Pages workflow with the new tag. The site uses the tag version in the generated CLI reference. Dry runs and runs without a new release skip deployment. To retry Pages alone, dispatch `pages.yml` on the release tag.
