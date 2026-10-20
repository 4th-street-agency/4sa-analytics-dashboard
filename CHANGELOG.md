# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow v0.x semver.

## [Unreleased]

### Changed

- The package now exports only the `./core`, `./theme` and `./cli` subpaths. There is no root import.
- `tsconfig` now emits declaration files.
- Added the `npm run test:smoke` consumer smoke test. It packs the package, installs it into a temp project, and checks the subpaths.

## [0.1.0]

First scaffold release. Installed as a git dependency pinned to a tag.

### Added

- Package scaffold with a core and theme split.
- `src/core`: layout, components, type scale, motion, semantic colors, HogQL, API routes, auth and funnels modules. Only the allowlist matcher (`allowlist.ts`) is implemented and tested. The other modules are placeholders.
- `src/theme`: `Theme` interface, `defineTheme()`, `validateTheme()` and WCAG contrast helpers. `ThemeInput` rejects layout, size and semantic color keys, and `validateTheme` rejects a brand color below 3:1 contrast against the card surface. Includes a sample placeholder theme, `example.theme.ts`.
- `4sa-analytics setup` CLI, with interactive prompts and a `--non-interactive` mode that reads secrets from environment variables.
  - PostHog and Resend connection checks, skippable with `--skip-checks`.
  - Writes env vars to Vercel with `vercel env add <NAME> <target> --project <name> --yes`, value via stdin only.
  - Optional `~/.secrets/<client>.env` file with mode 600 (`--write-secrets-file`, `--client`).
  - `--dry-run` prints planned actions by env var name, with no network calls or writes.
  - `--vercel-project <name>`: required for any run that writes to Vercel. Not needed for `--dry-run`.
  - `--posthog-host <url>`: required. Only `https://us.i.posthog.com` or `https://eu.i.posthog.com` is accepted. The app host is derived from it.
  - `--overwrite`: replaces an existing secrets file. It was named `--force` during scaffolding, and `--force` is not accepted.
  - Env vars `POSTHOG_HOST` and `POSTHOG_APP_HOST`.
- `prepare` script so `dist/` is built when the package is installed from git.
- `.env.example` with env var names only.
