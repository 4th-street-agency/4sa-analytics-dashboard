# 4sa-analytics-dashboard

4th Street Agency's client analytics dashboard. It is copied into each client's website and runs there, on the client's own accounts: first-party tracking, the client's own Postgres, and a dashboard at `/admin` with magic-link sign-in.

- **Install it into a website:** `INSTALL.md` (written for a coding agent working in the site's repo).
- **Update an installed site:** the "Updating an installed site" section of `INSTALL.md`, with `CHANGELOG.md`.
- **Agents start here:** `AGENTS.md`.
- **How the parts fit:** `docs/mvp-contract.md`.

## Onboarding sequence for an agent

The order to bring a new site onto the dashboard. `INSTALL.md` has the exact commands for each step; this is the map. **Owner** means a person with Owner access to the client's Vercel team and DNS. **Agent** means you. Stop at every Owner step, tell the Owner exactly what to do, and wait for them to confirm.

Every account below is the client's, in the client's name. Nothing is created on a 4th Street account.

| Service | What it does here | Who sets it up |
|---|---|---|
| Vercel (client's team) | Hosts the site, the functions and the settings | Already there |
| Neon, through the Vercel Marketplace | The Postgres database (`DATABASE_URL`) | Owner |
| Resend (client's account) | Sends the sign-in emails (`RESEND_API_KEY`) | Owner |
| The client's DNS host | Verifies the Resend sending domain | Owner |

### 0. Before you start (Agent)

Collect these, asking the Owner for anything you cannot find in the site:

- The site repo, and confirmation it is Astro 5 or later on Vercel with `@astrojs/vercel` (`INSTALL.md` step 1).
- The newest release tag of this repo. Install from a tag, never from `main`.
- The business time zone, as an IANA name such as `America/Chicago`.
- Who may sign in: full emails and `@domain` entries.
- The page the main form lives on, and a target conversion rate for the default funnel. 3% is only a placeholder.
- Where the client's DNS is managed, and the domain for sign-in email. The default is `mail.<domain>`.

### 1. Send the Owner one kickoff message (Owner)

DNS verification can take a while, so ask for all the Owner setup at once, before you build anything:

1. **Neon.** In Vercel, open the client's team, then Marketplace, and install **Neon**. Connect it to this project for **Production and Preview**. This adds `DATABASE_URL`. Only a team Owner can install it (`INSTALL.md` step 3).
2. **Resend domain.** In the client's Resend account, add the domain `mail.<domain>`, add the DNS records Resend shows at the client's DNS host, and wait until Resend says **Verified** (`INSTALL.md` step 7).
3. **Resend key.** Create an API key with **Sending access**, limited to that domain. The dashboard only sends email, so it needs nothing more.
4. **Settings.** In Vercel, project Settings, Environment Variables, for Production and Preview: `ANALYTICS_SECRET` (the output of `openssl rand -base64 32`), `ANALYTICS_ALLOWLIST`, `ANALYTICS_TIMEZONE`, `RESEND_API_KEY`, `ADMIN_EMAIL_FROM` (for example `<Site name> Analytics <analytics@mail.<domain>>`), `ANALYTICS_DEFAULT_FUNNEL` only when the main form is not on `/contact`, optionally `ANALYTICS_INTERNAL_IPS` with the team's and the client's office addresses, and optionally `ANALYTICS_LEAD_KINDS` (for example `form`) when only form submits should count as leads (`INSTALL.md` steps 3 and 7).

Never ask the Owner to paste a value into chat. Check names only, with `vercel env ls`.

### 2. Build on a branch (Agent)

While the Owner works, on a branch in the site repo:

1. Read the site: brand name, logo, accent, trailing slashes, and every place a lead happens (`INSTALL.md` step 1).
2. Copy `core/` from the tag into `analytics/`, and add `@neondatabase/serverless` (step 2).
3. Mount the routes, and serve `/a.js` and the dashboard under `/admin/` (step 4).
4. Brand `analytics/admin/config.js`. Its time zone must match `ANALYTICS_TIMEZONE` (step 5).
5. Add the tracker to the base layout, and one line in each form's confirmed success path (step 6).

### 3. Create the tables (Agent, or Owner)

Once Neon is connected and the default funnel is decided, run `analytics/db/migrate.mjs` against Preview (`INSTALL.md` step 3). Neon marks `DATABASE_URL` as Sensitive, so `vercel env pull` usually cannot read it. In that case the Owner runs the migration on their own machine, with the value from the Neon dashboard. The script never prints the value.

### 4. Check a Preview deploy (Agent)

Open the PR, confirm the Preview is built from its latest commit, and run every check in `INSTALL.md` step 8. Sign-in links are written to the Preview's function log until Resend is verified. Report each result with what you measured.

### 5. Go live (Owner's yes, then Agent)

Only with the Owner's explicit yes (`INSTALL.md` step 9):

1. Confirm Resend says Verified, and every setting exists for Production.
2. Run the migration for Production.
3. Merge by the site's own rules, then repeat the checks on the production domain with a real sign-in by email.
4. Report the production commit and the time tracking started.

## What is in the box

| Folder | What it is |
|---|---|
| `core/tracker/` | The browser script, no cookies of its own, no third parties |
| `core/edge/` | The A/B test middleware, copied to `middleware.ts` at the site root; it sets one cookie per running test |
| `core/server/` | Framework-free request handlers: collect, sign-in, data, funnels, status |
| `core/db/` | The Postgres schema and an idempotent migration |
| `core/admin/` | The dashboard UI, brand neutral; each site sets its name, logo and color |

Pages in this release: Summary, Leads, Traffic (Sources, Pages, Audience, Funnels), AI search, Content, Optimize (Heatmaps, A/B tests), Page map, Settings (People, Connections). Everyone who can sign in sees everything and can add, edit or delete funnels. There are no roles.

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
