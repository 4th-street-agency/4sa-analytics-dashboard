# 4sa-analytics-dashboard

Shared 4th Street Agency analytics dashboard package. Phase 2 scaffold: the core library, a per-client theme contract, and a setup CLI. It is not yet wired into any client site.

Status: scaffold only. No OVW code is included. The extraction from the OVW build happens in Phase 2 of the V2 spec.

## What the package is

One package that every 4SA analytics dashboard installs. It carries the parts that must be identical across clients (layout, components, queries, auth, funnel math) and a single theme file per client for the brand layer. A new client goes from zero to a working dashboard through the setup CLI, with no hand-edited env files.

## Core vs theme

| Core (identical everywhere, owned by the package) | Theme (one file per client) |
|---|---|
| Layout, grid, breakpoints, spacing, radius | Brand color, plus a contrast-safe variant computed at setup |
| Components, states, copy, tooltips, answer-line templates | Logo (SVG) and favicon paths |
| Type scale, weights, motion | Display and body font families and weights |
| Good, bad and flat delta colors, neutrals, surfaces | Preferred default mode (light or dark) |
| HogQL queries, API routes, auth, allowlist rule, rate limits | Client name, time zone, sender name |
| Funnel math and KPI logic | Lead event name mapping, if a client uses different event ids |
| Setup CLI and connection checks | Default KPI target and default funnel (data, not design) |

Rule: a theme can never change layout, sizes or semantic colors. This is enforced at the type level (`ThemeInput` rejects those keys) and at setup time (`validateTheme` rejects a brand color below 3:1 contrast against either the light or the dark card surface, since the dashboard can render in both modes).

## Repo layout

```
src/
  core/            Core library. Placeholders plus the real allowlist matcher. See src/core/README.md
  theme/           Theme interface, defineTheme(), validateTheme(), WCAG contrast helpers
    themes/        Theme files. example.theme.ts is a SAMPLE placeholder client, not a real client
  cli/             4sa-analytics CLI (setup command, checks, Vercel and secrets writers)
dist/              Build output (gitignored). The bin points at dist/cli/index.js
.env.example       Env var names with empty values. Names only
```

## Install

The package is installed as a git dependency. Consumers pin a release tag:

```
npm install github:4th-street-agency/4sa-analytics-dashboard#v0.x.y
```

Replace `v0.x.y` with the tag you want (see Releasing). Always pin a tag, never a branch. The `prepare` script builds `dist/` on install, so the consumer needs Node 20 or newer and access to the GitHub repo.

The package has three subpath exports: `@4sa/analytics/core`, `@4sa/analytics/theme` and `@4sa/analytics/cli`. There is no root import, so a bare `import ... from "@4sa/analytics"` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.

## Using the package

Import from the subpath you need. Each one is a separate entry point.

Core library (layout, components, allowlist and the other shared modules):

```ts
import { isAllowed, normalizeAllowlist } from "@4sa/analytics/core";
```

Theme contract (define and validate the per-client theme):

```ts
import { defineTheme, validateTheme, contrastRatio } from "@4sa/analytics/theme";
import type { Theme, ThemeInput } from "@4sa/analytics/theme";
```

Setup CLI library surface (for code that drives setup directly):

```ts
import { registerSetupCommand, runSetup, formatSummary, parseSetupInput } from "@4sa/analytics/cli";
import type { SetupConfig, StepResult } from "@4sa/analytics/cli";
```

The executable is separate. The `4sa-analytics` bin points at `dist/cli/index.js`, so `node dist/cli/index.js setup` still works.

## Releasing

Releases follow v0.x semver: bump `version` in `package.json` and add a `CHANGELOG.md` entry in the PR, then, only after it merges, tag that `main` commit `vX.Y.Z` and push the tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) so consumers can pin `...#vX.Y.Z`.

## Setup CLI

Build first, then run:

```
npm install
npm run build
node dist/cli/index.js setup
```

Interactive prompts ask for: PostHog project id, PostHog ingest host, PostHog personal API key (read-only query scope), Resend API key, sender name and address, allowlist (domains like `@example.com` and exact addresses), Vercel project, and Vercel target (`preview` by default).

Flags:

- `--dry-run`: no network calls, no Vercel writes, no file writes. Prints the planned actions by env var name. Does not need `--vercel-project`.
- `--skip-checks`: skips the PostHog and Resend connection checks.
- `--non-interactive`: reads every secret from environment variables. Fails with the list of missing names.
- `--posthog-host <url>`: required. Must be exactly `https://us.i.posthog.com` or `https://eu.i.posthog.com`. No `us` or `eu` shorthand, and no other value is accepted. The app host (`https://us.posthog.com` or `https://eu.posthog.com`) is derived from it and written as `POSTHOG_APP_HOST`.
- `--vercel-project <name>`: required for any run that writes to Vercel. Not needed for `--dry-run`.
- `--overwrite`: replace an existing `~/.secrets/<client>.env`. This flag was previously `--force`. `--force` was removed and is not accepted.
- `--posthog-project-id <id>`, `--sender-name <name>`, `--sender-email <address>`, `--allowlist <list>`, `--vercel-target <preview|production>`, `--client <slug>`, `--write-secrets-file`.

The setup CLI writes both `POSTHOG_HOST` (the ingest host you passed) and `POSTHOG_APP_HOST` (the derived app host) to Vercel and, if requested, the secrets file. Neither is read from the environment. `--posthog-host` is the only input for the host, including in non-interactive mode.

Secrets are never accepted as flags. A key on the command line ends up in shell history.

The setup run checks:

1. PostHog: runs `SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 DAY` through the query API.
2. Resend: lists the account's domains and checks that the sender's domain is `verified`.
3. Vercel: writes each env var by name with `vercel env add <NAME> <target> --project <name> --yes`. The project comes from `--vercel-project`. The value goes through stdin only. The CLI prints names, never values.
4. Optional: writes `~/.secrets/<client>.env` with mode 600. An existing file is only replaced with `--overwrite`.

The summary screen prints PASS, FAIL or SKIP for each step.

## Dev commands

```
npm install          Install dependencies
npm run typecheck    tsc --noEmit with strict mode
npm run build        Compile src/ to dist/
npm test             Build, then run node:test on all compiled test files
npm run setup        Build, then run the setup CLI
npm run test:smoke   Build, pack, and install into a temp project. Needs network and npm. Separate from npm test
```

### Consumer smoke test

`npm run test:smoke` builds the package, packs it, and installs the tarball into a temporary consumer project, so it needs network access and npm. It is kept apart from `npm test` on purpose. It asserts that the `core`, `theme` and `cli` subpaths type-check under NodeNext, that `core`, `theme` and `cli` import and run, and that a bare `@4sa/analytics` root import fails. The temp directory is removed when the run ends.

## Security notes

- No secrets in git. `.env` and `.env.*` are gitignored. Only `.env.example` (names, empty values) is committed.
- Real client values live in `~/.secrets/<client>.env` (mode 600) and in Vercel env vars.
- The CLI never prints, logs or echoes a secret value. The Vercel step never shows the Vercel CLI's output. A failure reports only the variable name and the exit code.
- The PostHog personal API key should be scoped to read-only queries. Do not give it write scopes.
- The Resend key should be sending-only and scoped to the client's mail subdomain.
- Resend check: the step reports SKIP only when the domain check returns HTTP 401 with an error body whose `name` is `restricted_api_key`, which is how Resend reports a sending-only key. Invalid, inactive, and suspended keys FAIL, as does any other non-2xx response, including 403 `restricted_api_key` (key not active), and any error body that is not JSON or has no string `name`. The SKIP message is "Resend key is sending-only; domain check needs a full-access key. Verify the domain in the Resend dashboard." Pass `--skip-resend-check` to skip the check on purpose.
- `--replace-vercel`: `vercel env add` fails if the variable name already exists in Vercel. By default the tool never overwrites. It reports the existing name and asks you to pass `--replace-vercel`. With `--replace-vercel` it overwrites those variables.
- `--dry-run` needs none of `POSTHOG_PERSONAL_API_KEY`, `RESEND_API_KEY`, or `--vercel-project`.
- Allowlist entries are the only gate on who can sign in to the dashboard. Login responses are the same for allowed and disallowed addresses.
