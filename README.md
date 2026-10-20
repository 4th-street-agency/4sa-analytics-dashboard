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

Rule: a theme can never change layout, sizes or semantic colors. This is enforced at the type level (`ThemeInput` rejects those keys) and at setup time (`validateTheme` rejects a brand color below 3:1 contrast against the card surface).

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

Open decision, not yet made. Two options are on the table:

- **Option A: private npm package under the @4sa scope.** Published to a private registry, installed with `npm install @4sa/analytics`.
- **Option B: git dependency.** Installed straight from the repo, for example `npm install git+ssh://git@github.com/<org>/4sa-analytics-dashboard.git#<tag>`.

Pick one before the first client install. Tracked in the V2 spec, section 13, item 8.

## Setup CLI

Build first, then run:

```
npm install
npm run build
node dist/cli/index.js setup
```

Interactive prompts ask for: PostHog project id, host (US or EU), PostHog personal API key (read-only query scope), Resend API key, sender name and address, allowlist (domains like `@example.com` and exact addresses), Vercel project, and Vercel target (`preview` by default).

Flags:

- `--dry-run`: no network calls, no Vercel writes, no file writes. Prints the planned actions by env var name.
- `--skip-checks`: skips the PostHog and Resend connection checks.
- `--non-interactive`: reads every secret from environment variables. Fails with the list of missing names.
- `--posthog-project-id <id>`, `--posthog-host <us|eu>`, `--sender-name <name>`, `--sender-email <address>`, `--allowlist <list>`, `--vercel-project <name>`, `--vercel-target <preview|production>`, `--client <slug>`, `--write-secrets-file`, `--force`.

Secrets are never accepted as flags. A key on the command line ends up in shell history.

The setup run checks:

1. PostHog: runs `SELECT count() FROM events WHERE timestamp > now() - INTERVAL 1 DAY` through the query API.
2. Resend: lists the account's domains and checks that the sender's domain is `verified`.
3. Vercel: writes each env var by name with `vercel env add <NAME> <target>`. The value goes through stdin only. The CLI prints names, never values.
4. Optional: writes `~/.secrets/<client>.env` with mode 600.

The summary screen prints PASS, FAIL or SKIP for each step.

## Dev commands

```
npm install          Install dependencies
npm run typecheck    tsc --noEmit with strict mode
npm run build        Compile src/ to dist/
npm test             Build, then run node:test on dist/*/*.test.js
npm run setup        Build, then run the setup CLI
```

## Security notes

- No secrets in git. `.env` and `.env.*` are gitignored. Only `.env.example` (names, empty values) is committed.
- Real client values live in `~/.secrets/<client>.env` (mode 600) and in Vercel env vars.
- The CLI never prints, logs or echoes a secret value. Error text is scrubbed of values before it is shown.
- The PostHog personal API key should be scoped to read-only queries. Do not give it write scopes.
- The Resend key should be sending-only and scoped to the client's mail subdomain.
- Allowlist entries are the only gate on who can sign in to the dashboard. Login responses are the same for allowed and disallowed addresses.
