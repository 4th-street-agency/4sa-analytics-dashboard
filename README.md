# 4sa-analytics-dashboard

4th Street Agency's client analytics dashboard. It is copied into each client's website and runs there, on the client's own accounts: first-party tracking, the client's own Postgres, and a dashboard at `/admin` with magic-link sign-in.

- **Install it into a website:** `INSTALL.md` (written for a coding agent working in the site's repo).
- **Update an installed site:** the "Updating an installed site" section of `INSTALL.md`, with `CHANGELOG.md`.
- **Agents start here:** `AGENTS.md`.
- **How the parts fit:** `docs/mvp-contract.md`.

## What is in the box (0.2.0)

| Folder | What it is |
|---|---|
| `core/tracker/` | The browser script, under 3 KB gzip, no cookies, no third parties |
| `core/server/` | Framework-free request handlers: collect, sign-in, data, funnels, status |
| `core/db/` | The Postgres schema and an idempotent migration |
| `core/admin/` | The dashboard UI, brand neutral; each site sets its name, logo and color |

Pages in this release: Summary, Leads, Traffic (Sources, Pages, Audience, Funnels), AI search (AI referrals), Settings (People, Connections). Everyone who can sign in sees everything and can add, edit or delete funnels: the client has the same access as the 4th Street team.

## Checks

```bash
cd core && npm install && npm test && npm run typecheck
node core/tracker/test.mjs
node core/admin/smoke.mjs
node core/admin/check.mjs
```

The browser checks need Playwright and axe-core; set `ANALYTICS_TEST_MODULES` to a `node_modules` folder that has them if this repo does not.

## Releasing

Bump the version in `package.json`, add the `CHANGELOG.md` entry with any **Action needed** items, merge, then tag the `main` commit `vX.Y.Z`. Installs pin a tag.

## Legacy

`src/` is the 0.1.0 scaffold (theme contract, contrast checks, setup CLI with PostHog checks). It is superseded by `core/` and is not used by installs.
