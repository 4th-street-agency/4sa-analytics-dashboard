# Install the 4SA analytics dashboard into a website

This guide is written for a coding agent working in a client's website repo. Follow it top to bottom. Each step says who does it: **Agent** (you), or **Owner** (a person with Owner access to the client's Vercel team, or the client's DNS). When a step belongs to the Owner, stop, tell them exactly what to do in plain words, and wait for them to confirm before you continue.

What you get: first-party tracking on every page, leads counted from phone clicks, email clicks and confirmed form submits, the client's own Postgres database, and a dashboard at `/admin` with magic-link sign-in. Everyone who can sign in sees every page and every figure.

Supported sites: Astro 5 or later with the `@astrojs/vercel` adapter, deployed on Vercel. Other stacks can mount the same handlers; adapt step 4.

## Ground rules

- **Everything is the client's.** The database, the env settings and the email account live in the client's own Vercel team and accounts. Nothing is created on a 4SA account.
- **Never print, paste or commit a secret value.** Refer to settings by name only (`DATABASE_URL`, `ANALYTICS_SECRET`). If a command would print a value, do not run it. `.env*` files stay git-ignored.
- **Never send a test lead through the site's real form**, and never trigger the site's lead webhook (for example a CRM or GHL hook) to test this. Prove the pipeline with the tracker's test event (step 8), which is stored but excluded from every figure.
- **Brand values come from the site**, never from this repo. The dashboard ships neutral.
- Work on a branch in the site repo, open a PR, and follow the site project's own merge and deploy rules. Going live on the production domain needs the Owner's explicit yes.

## 1. Read the site (Agent)

1. Confirm the stack: `astro.config.*` uses `@astrojs/vercel`, and the project deploys on Vercel. Note whether pages are static (`output: 'static'`, the default) or server rendered.
2. Find the site's brand values, in this order, and write them down for step 5:
   - **Name:** the site config file (for example `src/lib/site.ts` or `src/config.ts`), else `og:site_name`, else the schema.org Organization name, else the `<title>` brand part.
   - **Logo:** a square icon or mark in `public/` used by the header (for example `/images/brand/<name>-icon.png`), else the apple-touch-icon, else the favicon. Use a public URL path.
   - **Accent:** the primary brand color token in the site's CSS (for example `--color-brand`, `--color-primary`, or the color used on the main buttons). Keep the client's color as it is, even if it is light.
   - **Timezone:** where the business operates, as an IANA name (for example `America/Chicago`).
3. Find every place a lead happens:
   - Phone and email links (`a[href^="tel:"]`, `a[href^="mailto:"]`): nothing to do, the tracker records them.
   - Each form, and the code that runs **after the server confirms** the submit (the success handler of the fetch, or the thank-you page). You will add one line there in step 6.
4. Check the site's own tracking (GA4, GTM, Clarity, others) and leave it untouched. This dashboard runs alongside it.
5. Check how the site handles trailing slashes (`trailingSlash` in `astro.config.*` and in `vercel.json`). The dashboard loads its files from absolute `/admin/...` paths, so `/admin` and `/admin/` both work. If the site forces a trailing slash on every URL, read the note on API routes in `analytics/server/README.md`.

## 2. Copy the package (Agent)

The package is copied into the site, not installed from npm, so the site keeps working on its own.

```bash
git clone --depth 1 --branch <tag-or-main> https://github.com/4th-street-agency/4sa-analytics-dashboard /tmp/4sa-analytics
mkdir -p analytics
cp -R /tmp/4sa-analytics/core/. analytics/
echo "<tag or commit sha>" > analytics/VERSION
```

- If the site runs `astro check` or `tsc` across the whole repo, add `analytics` to `exclude` in its `tsconfig.json`. `analytics/test/` imports test-only packages the site does not have.
- Do not edit files inside `analytics/` except `analytics/admin/config.js` and `analytics/review-pages.json`. Updates replace the folder; site-specific code lives outside it.
- Add the package's one runtime dependency to the site: `@neondatabase/serverless` (the version in `analytics/package.json`), with the site's package manager. The handlers are TypeScript; Astro compiles them, so no build step is added.

## 3. Database (Owner, then Agent)

**Owner:** in Vercel, open the client's team, go to Marketplace, install **Neon** (Postgres), and connect it to this project for **Production and Preview**. This adds `DATABASE_URL`. Only a team Owner can install marketplace integrations.

**Agent**, before migrating, decide the site's default funnel. The generic seed is Visited the site, then Viewed `/contact`, then Sent the form. If the site's main form lives on another page (for example `/get-started` or `/quote`), the Owner adds `ANALYTICS_DEFAULT_FUNNEL` for Production and Preview, as JSON, for example:

```json
{"name":"Visit to lead","target":3,"steps":[{"kind":"page","value":"*"},{"kind":"page","value":"/get-started"},{"kind":"event","value":"lead_form_submitted"}]}
```

The funnel is seeded only into an empty database, so set it before the first migration. Ask the Owner for the target conversion rate; 3 is a placeholder. After install, anyone who can sign in can edit it and add more from Traffic, Funnels.

**Agent**, after the Owner confirms:

```bash
vercel env ls | grep -E "DATABASE_URL"          # names only, values are not shown
vercel env pull .env.local --environment=preview # writes values to a git-ignored file; do not open or print it
node --env-file=.env.local analytics/db/migrate.mjs
```

The migration is idempotent. Run it again for Production when going live (`vercel env pull .env.production.local --environment=production`, then the same command with that file). Delete the pulled files afterwards.

The pull does not work when a setting is marked **Sensitive** in Vercel, which is how Neon's integration marks `DATABASE_URL` by default. `vercel env pull` then writes a placeholder (empty, or the text `[SENSITIVE]` in recent CLI versions), and the migration stops with "DATABASE_URL is not set to a postgres:// or postgresql:// connection string". Then the **Owner** runs the migration on their own machine instead: from the site repo, `DATABASE_URL='<connection string from the Neon dashboard>' node analytics/db/migrate.mjs`. Paste only the value, starting with `postgresql://`. The migration strips a stray `DATABASE_URL=`, `=` or quotes, and never prints the value. Never ask for the value in chat and never write it to a file.

## 4. Mount the routes (Agent)

Create these files in the site. Each exports `prerender = false` so it runs as a serverless function on a static site. The exact import names are in `analytics/server/README.md`; use them as written there.

| Route | File | Handler |
|---|---|---|
| `POST /api/a/collect` | `src/pages/api/a/collect.ts` | collect |
| `POST /admin/api/login` | `src/pages/admin/api/login.ts` | auth (login) |
| `GET /admin/api/verify` | `src/pages/admin/api/verify.ts` | auth (verify) |
| `POST /admin/api/logout` | `src/pages/admin/api/logout.ts` | auth (logout) |
| `GET /admin/api/me` | `src/pages/admin/api/me.ts` | auth (me) |
| `GET /admin/api/data` | `src/pages/admin/api/data.ts` | data |
| `POST, PUT, DELETE /admin/api/funnels` | `src/pages/admin/api/funnels.ts` | funnels (export all three methods) |
| `PUT /admin/api/leads` | `src/pages/admin/api/leads.ts` | leads |
| `GET /admin/api/status` | `src/pages/admin/api/status.ts` | status |
| `GET, POST, PUT, DELETE /admin/api/*` (every other path) | `src/pages/admin/api/[...path].ts` | handle (export all four methods) |

Each file follows this pattern (names from the server README):

```ts
import type { APIRoute } from 'astro';
import { collect } from '../../../../analytics/server/collect.ts';
export const prerender = false;
export const POST: APIRoute = ({ request }) => collect(request, process.env);
```

The last row is one catch-all file for every path in `analytics/server/router.ts` (`ROUTES`): the cron, the Content pages, the AI audit, Search Console's connect and callback, and the agent endpoint. New routes in later releases go through it, so they need no new file. A specific file above wins over the catch-all, so the existing files keep working as they are.

```ts
// src/pages/admin/api/[...path].ts
import type { APIRoute } from 'astro';
import { handle } from '../../../../analytics/server/router.ts';
export const prerender = false;
const route: APIRoute = ({ request }) => handle(request, process.env);
export const GET = route;
export const POST = route;
export const PUT = route;
export const DELETE = route;
```

These files pass plain `process.env`, so the site's name (what agents read from `get_client`, and the name the AI audit reports for the site) is the first brand name on Settings, Company. A route that passes `{ ...process.env, site: { name } }` sets it there instead.

On a site with plain Vercel functions instead of Astro, the same body goes in `api/admin/[...path].ts`, exporting `GET`, `POST`, `PUT` and `DELETE` that each return `handle(request, process.env)`, with a rule in `vercel.json` that sends every `/admin/api/` path to that one file:

- With `rewrites`: `{ "source": "/admin/api/:analyticsRoute*", "destination": "/api/admin/[...path]" }`. Vercel adds a named parameter the destination does not use to the query string, so the name must be one no route reads: `:path*` adds `?path=`, which the Heatmaps route reads as the page to show. Not yet proven on a live site; on the Preview check that a new path (`/admin/api/ab`) answers 401, not the 404 page, and that Heatmaps loads the home page.
- With legacy `routes`: `{ "src": "/admin/api/(.*)", "dest": "/api/admin/[...path]" }`, placed after any explicit routes the site keeps for its older files. Proven on a live install.

Name the file itself in the destination. A destination built from the captured path, such as `/api/admin/$1`, does not reach a bracketed file: Vercel serves the site's 404 page instead (seen on a live install, 2026-11-10). `handle` reads the original path after `/admin/api/` (or `/api/admin/`), so every route still lands in the right place. Give that function `maxDuration: 300` under `functions` in `vercel.json`.

Serve the static parts:

- The tracker at `/a.js`: copy `analytics/tracker/tracker.js` to `public/a.js` (add the copy to the build, for example a `prebuild` script, so updates flow through).
- The dashboard at `/admin/`: copy only `analytics/admin/index.html`, `config.js` and `files/` to `public/admin/` the same way. The rest of that folder (README, tests, fixtures, check scripts) is not for publishing. Vercel serves `/admin/` from the static files and `/admin/api/*` from the functions.
- If the site's tests build a throwaway copy of the site, that copy needs `analytics/` too, and needs the same copy step run before its build.
- Send security headers on the dashboard, on BOTH `/admin` and `/admin/(.*)`: `/admin/` redirects to `/admin`, so a `/admin/(.*)` rule alone never reaches the page itself. The dashboard loads no third-party code, so this policy is enough. `'unsafe-inline'` for styles is needed because the page builders set style attributes. Proven on a live install.
  ```json
  { "source": "/admin", "headers": [
    { "key": "X-Robots-Tag", "value": "noindex, nofollow" },
    { "key": "Content-Security-Policy", "value": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
    { "key": "X-Frame-Options", "value": "DENY" },
    { "key": "X-Content-Type-Options", "value": "nosniff" },
    { "key": "Referrer-Policy", "value": "same-origin" } ] }
  ```
  Repeat the same block with `"source": "/admin/(.*)"`. A site that already has a stricter site-wide CSP keeps it for its own pages and uses this one for `/admin`.
- Keep `/admin` out of search: add `Disallow: /admin` to `robots.txt` and do not list it in the sitemap. The dashboard also sends `noindex`.
- Scheduled work (deleting old form entries, the Search Console sync, target prompts, suggestions, Notion read back, impact measurement, site health, the AI audit, the visibility score and the content index, each but the first as its key is turned on) runs from one daily Vercel Cron on the catch-all route. Add it to `vercel.json`, and give the catch-all up to 300 seconds, since one run waits on outside services:

  ```json
  { "crons": [{ "path": "/admin/api/cron", "schedule": "0 13 * * *" }] }
  ```

  Vercel calls the path with `Authorization: Bearer <CRON_SECRET>`. Each job runs only once its key is set (step 7), and a job with work left calls the route again, up to 12 times a day. Projects with Fluid compute (the default on new Vercel projects) already allow 300 seconds. Otherwise set `maxDuration: 300` in the Vercel adapter options in `astro.config.*`, or, on plain Vercel functions, for that file under `functions` in `vercel.json`. On Astro this is one setting for every route on the site. It is a ceiling, not a target: other routes still finish as fast as they did, so give any route of the site's own that calls an outside service its own timeout. A site that had the cron on `/admin/api/prompts` moves it to `/admin/api/cron`: the prompts route no longer runs the sweep.

## 5. Brand the dashboard (Agent)

Edit the `defaults` object in `analytics/admin/config.js` (the only file inside `analytics/` you change) with the values from step 1:

```js
const defaults = {
  name: '<Site name>',
  logoUrl: '/images/brand/<icon>.png', // or null for a monogram from the name
  accent: '#<hex>',
  timezone: 'America/Chicago',
  domain: G.location && G.location.hostname ? G.location.hostname : ''
};
```

The header comment in that file describes each field.

A site can also add its own pages to the dashboard menu, such as a launch plan, with `pages` in the same object. The script for each lives in the site, outside `analytics/`. See "Site pages" in `analytics/admin/README.md`.

**Page map.** Every site gets a **Page map** in the menu, between Content and Settings: one card for every live page, found in the sitemap, Search Console, recorded visits and the site health crawl, with its last 28 days (views, leads, search clicks, open issues). It needs no setting and makes no paid call. It reads the sitemap from Your site's own domain, so set Your site first on a Preview (step 7). Cards are grouped as Home, Pages (top-level pages with nothing under them), one group per first path segment, and Redirects. To group pages your own way, add `pageMap` to the same object; the first group whose prefix matches a path wins, and anything left falls back to the default groups:

```js
pageMap: {
  groups: [
    { label: 'Company', match: ['/about', '/team', '/careers'] },
    { label: 'Legal', match: ['/privacy-policy', '/terms'] }
  ]
}
```

**URL map for a migration.** A site that moved from another platform can lay its URL map over the Page map: on the Page map, **Import URL map** takes a CSV with a header line and one row per old address. It reads `old_url` (required), `new_url`, `decision`, `reason`, `notes`, `status_code`, `live_status` and `redirect_target`, plus `has_clicks` and `has_backlinks`, so both of the formats our migrations write import as they are. `keep`, `retire`, `review`, `ignore` and `new` read as written, and any other decision shows as it is. A retire or redirect puts the old URL in the Redirects group and adds "was /old-path, 301" to the page it sends people to. A row whose old URL is not live still shows, marked Not live. Up to 5,000 rows and 1 MB. Importing again replaces the map; **Remove URL map** deletes it.

Set `ANALYTICS_TIMEZONE` to the same zone in step 7. The two must match: the dashboard's Today and "yesterday" come from `config.js`, and the server counts days in `ANALYTICS_TIMEZONE`. If that setting is missing or misspelled, Settings > Connections shows a Time zone row that says "Check this".

## 6. Add tracking to the site (Agent)

1. In the base layout, on every page, add:

   ```astro
   <script is:inline defer src="/a.js" data-endpoint="/api/a/collect"></script>
   ```

2. In the **confirmed success** path of each form that is a lead (never on submit click, never on validation), add one line, using the form's id as the target. Leave the line out of forms that are not leads, such as a careers application or a newsletter signup; only forms that send this event count:

   ```js
   window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact' } }));
   ```

   If success is a redirect to a thank-you page, dispatch it on that page instead, once. A site that also keeps form entries (step 14) adds the submission's ID to this line as `ref`.

3. Do not change how the form submits or where it posts. This is one added line.

4. **Only if the site asks visitors for consent before analytics** (its privacy or cookie policy says analytics stay off until the visitor opts in): add `data-consent="required"` to the tag. The tracker then stores nothing and sends nothing until the first-party cookie `_4sa_consent=1` is set. The site's own consent banner does two things when the visitor allows analytics, and the reverse when they withdraw:

   ```js
   document.cookie = '_4sa_consent=1; Path=/; Max-Age=15552000; SameSite=Lax; Secure'; // withdraw: '_4sa_consent=; Path=/; Max-Age=0'
   window.dispatchEvent(new Event('4sa:consent'));
   ```

   Tracking starts on the page where the visitor agreed, without a reload. On withdrawal the tracker removes its ids from the browser's storage and sends nothing more. Visitors who never agree are not counted at all, so the dashboard shows consenting visitors only. The cookie's lifetime is the site's call (6 months above). On such a site, set `consentCookie` in the A/B middleware too (step 11). Leave this out on a site that does not ask for consent: nothing changes there.

## 7. Settings (Owner, then Agent)

**Owner** adds these in Vercel, project Settings, Environment Variables, for **Production and Preview**. Tell them how to make each value and never ask them to paste a value into chat:

| Name | Value |
|---|---|
| `ANALYTICS_SECRET` | A random value: run `openssl rand -base64 32` and paste the output |
| `ANALYTICS_ALLOWLIST` | Who can sign in from hosting, comma separated: full emails and `@domain` entries, for example `owner@client.com,@4thstreetagency.com`. People added on Settings, People are kept in the database, not here |
| `ANALYTICS_TIMEZONE` | The zone from step 1, for example `America/Chicago` |
| `ANALYTICS_DEFAULT_FUNNEL` | Optional, see step 3. Only when the main form is not on `/contact` |
| `ANALYTICS_SESSION_DAYS` | Optional. Days a signed-in browser stays signed in after its last visit to the dashboard, from 1 to 90. Default 30 |
| `ANALYTICS_LEAD_KINDS` | Optional. Which lead kinds count as leads: `form`, `call`, `email`, comma separated. Default all three. Set `form` when the site's phone or email links are not real enquiries; those taps are still shown on Calls and Emails, as clicks |
| `MONID_API_KEY` | The default route for every paid feature. The client's own Monid key, from their account at app.monid.ai, billed to that account. It turns on Target prompts and the AI visibility part of the AI audit, and, unless the provider's own key below is set, keyword volume and research, competitor keywords and authority, Site health and the AI audit crawls, the site content index (embeddings) and the tone of AI answers. When Google limits PageSpeed it measures the page through Monid instead. Twenty prompts on ChatGPT, Gemini and Google AI Mode, weekly, cost about $0.90 a month |
| `ANALYTICS_MONID_MONTHLY_CAP` | Optional. The most everything that runs through Monid may spend in a calendar month, in US dollars: prompts, the audit, keywords, crawls, embeddings, tone and the PageSpeed fallback share it. Default `5` |
| `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` | Optional, both together. They turn on Content, Search Console, the ranking suggestions, keyword targets to improve, impact measurement, and the search part of the visibility score. The Owner creates them in the client's own Google Cloud project (see "Search Console" below) |
| `PAGESPEED_API_KEY` | Optional. A key from the client's Google Cloud project with the PageSpeed Insights API enabled. PageSpeed scores in site health and the AI audit work without it at low volume; the key only raises Google's limit. When Google limits a call and `MONID_API_KEY` is set, that page is measured through Monid at $0.005 |
| `NOTION_TOKEN` | Optional. The secret of an internal integration the Owner creates in the client's Notion workspace (notion.so/my-integrations). It turns on Push to Notion for briefs, and reading their status back. In Notion, open the database the team plans content in, choose Connections, and add the integration; then pick that database on Content, Suggestions |
| `OPENAI_API_KEY` or `GEMINI_API_KEY` | Optional override, either one. Without them the content index, and reading each answer for its tone and the businesses it recommends, run through `MONID_API_KEY`, where a read often fails and is tried again. With one, the client's own key is used instead, for the site content index (so briefs can see the pages the site already has and which to link) and that reading on Target prompts, billed to that account. Switching between them and Monid re-embeds the site, since each model's vectors are kept apart |
| `ANALYTICS_MCP_KEY` | Optional, and not needed once a key is created on Settings, Connections, Agent access. A random value of 32 characters or more: run `openssl rand -base64 32`. It is a master key with full access to `/admin/api/mcp` (see "Agent access" below). With it unset and no agent key created, the endpoint answers 503 and lets no one in |
| `CRON_SECRET` | Needed with `MONID_API_KEY`, the Google pair or any optional key, and for form entries (step 14): a random value (`openssl rand -base64 32`). Vercel sends it with each cron call, and the cron route (`/admin/api/cron`) refuses a call without it, so no scheduled job runs until it is set |
| `ANALYTICS_INTERNAL_IPS` | Optional. The office or home addresses of the team and the client, as single addresses or ranges such as `192.0.2.0/24`, comma separated. Their visits are tagged internal and left out of the figures |
| `RESEND_API_KEY` | From the client's Resend account (see below) |
| `ADMIN_EMAIL_FROM` | For example `<Site name> Analytics <analytics@mail.<domain>>` |

**Add person and Remove.** Settings, People adds one full email address, from any domain. It takes effect at that person's next sign-in, with no redeploy, and sends no email. It needs the migration from step 3. Remove applies only to people added there. It ends their access on their next request, signs them out of every browser, cancels their unused sign-in links and revokes any agent keys they made; a review site page they already opened can stay open to them for up to 12 hours, until its key cookie expires. `@domain` rules and anyone set in hosting are changed only in `ANALYTICS_ALLOWLIST`. People are changed only on the live dashboard: on the review site the form and Remove are hidden, and the people route answers `403` "Change people on the live dashboard." to `POST` and `DELETE`.

**Smallest key set.** Monid first, fewest keys: a site runs every feature on one Monid key and the Google pair, plus the settings every install has. That is:

- Every install: `DATABASE_URL` (added by Neon in step 3), `ANALYTICS_SECRET`, `ANALYTICS_ALLOWLIST`, `ANALYTICS_TIMEZONE`, and `RESEND_API_KEY` with `ADMIN_EMAIL_FROM` (Production refuses to send sign-in links without them).
- For the features: `MONID_API_KEY`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `CRON_SECRET` so the scheduled jobs run.

`OPENAI_API_KEY` or `GEMINI_API_KEY`, and `PAGESPEED_API_KEY` are optional overrides: set one only to use the client's own account with that provider, and it then wins over Monid. Push to Notion is not on Monid and keeps its own setting (`NOTION_TOKEN`). Agent access needs no setting: its keys are created on Settings, Connections (`ANALYTICS_MCP_KEY` stays as an optional master key).

What it costs on Monid, at the default settings, for one site in a typical month: about $2.35, inside the default $5 cap. Twenty target prompts checked weekly on the three default engines are about $0.91. The weekly site health crawl of up to 150 pages is about $0.65. One AI audit (150 pages read, the twenty prompts on three engines) is about $0.36. One keyword refresh is about $0.14, one competitor refresh for three competitors about $0.14, and one authority lookup about $0.07. Embedding about 100 pages weekly and reading the answers add about $0.07 together. PageSpeed is free unless Google limits it; if every PageSpeed call in a month fell back to Monid it would add about $0.48. Fifty prompts, or checking prompts daily, needs a higher `ANALYTICS_MONID_MONTHLY_CAP`.

**Search Console (Owner):** every key is the client's, so this is the client's own Google OAuth app, never a 4SA one.

1. In the client's Google Cloud project (console.cloud.google.com), enable the **Google Search Console API**.
2. Set up the OAuth consent screen, then **publish it to "In production"**. An app left in "Testing" loses Search Console access after 7 days. The only scope asked for is read-only Search Console.
3. Create an OAuth client of type **Web application**, with the authorized redirect URI `https://<domain>/admin/api/google/callback` (the production domain). Its client ID and secret are `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.
4. After deploy, set **Your site** on AI search, Target prompts to the domain you track (without `www.`), so the property, the crawls and the citation checks look for the real site and not this address. Then a Google user with access to the site's Search Console property signs in to `/admin` and selects **Connect Search Console**, either on Settings, Connections or on Content, Search Console. A user owned by the client is best: a grant from an agency user ends when that user loses access. Connect also works from a Preview whose address is an authorized redirect URI; Preview and Production read the same stored grant when they share a database. The first sync backfills 16 months, in batches, over the next runs, or now with **Sync now**. If the page says to turn on the Google Search Console API, step 1 was missed: turn it on in that project, wait a few minutes, then select **Sync now**. If none of the Google user's properties match Your site, the page lists them to pick from.
5. To connect from a Preview, for example to test before a release reaches Production, first set **Your site** to the real domain on AI search, Target prompts, What the checks look for, and add the Preview's stable address as a second redirect URI: `https://<preview alias>/admin/api/google/callback`. Remove that URI after the test. A Preview that shares Production's database also shares the grant.

**Agent access:** Any coding agent that speaks MCP can read and work this site's suggestions, Search Console, traffic and leads, keywords, competitors, site health, prompts and audits, with the same checks and spending caps as the pages. Anyone signed in creates a key on Settings, Connections, Agent access, with **Create agent key**: a name, and **Full** or **Read only** (read only keys see only the tools that read, so they cannot change anything or spend money, and they never see `get_lead_entries`, which gives people's names and messages). The key is shown once, with copy buttons for the URL, the Claude Code command with the key filled in, the Codex command and its `config.toml` lines, a JSON snippet for other MCP clients, and the key alone. Each person connects from their own environment, never from a shared config file:

```bash
claude mcp add --scope user --transport http analytics https://<domain>/admin/api/mcp --header "Authorization: Bearer <agent key>"
```

For Codex, add the server with the name of an environment variable that holds the key, then set `ANALYTICS_AGENT_KEY` to the agent key in the environment Codex runs in. The key never goes on the command line:

```bash
codex mcp add analytics --url https://<domain>/admin/api/mcp --bearer-token-env-var ANALYTICS_AGENT_KEY
```

Give each agent its own key, so one can be revoked on its own. Only a hash of each key is stored; a lost key cannot be shown again, so revoke it and create another. `ANALYTICS_MCP_KEY`, when set, works as well, with full access.

There are 62 tools. `get_lead_entries` reads what people wrote in the site's forms, on a site that keeps form entries (step 14; free, a full agent key). `list_review_queue` lists the review board's pull requests (step 13; free, read only). `queue_page_for_review` and `remove_from_review_queue` remain only to say that pages now come from pull requests. `add_competitors` and `remove_competitor` keep the Competitors list (up to 20 rivals, free, a full agent key); removing a rival also deletes its keyword data and authority numbers. `list_review_comments` and `resolve_review_comment` read and resolve review comments (step 12); attached files are listed by name only. The Optimize tools let an agent run an A/B test end to end: read `get_heatmap` and the results, build the variant page and `middleware.ts` in the site's code, then `create_ab_test`, `start_ab_test` (which first reads the live pages and refuses a variant that is missing, redirects, or is not noindex with a canonical to the original), `get_ab_test` (its `split.ok` says whether visitors are really being split), `stop_ab_test` and `declare_ab_winner`. Free ones say so; paid ones name their cost and stop at the same caps, in the same words, as the pages. The call log keeps the tool, the time, whether it worked and which agent key made the call, never the arguments or the key.

**Email (Owner):** in the client's Resend account, add the domain `mail.<domain>`, add the DNS records Resend shows at the client's DNS host, and wait for Resend to say Verified. Until then, sign-in links work only on Preview, where they are written to the function log. Production refuses to send sign-in links without email and says so.

**Internal traffic:** the team's and the client's own visits are left out of every figure. Anyone who signs in to `/admin` tags that browser automatically. For client staff who never sign in, give them the link `https://<domain>/?internal=1` to open once on each device. Settings > Connections shows the tag and a switch to count internal traffic.

**Agent** checks the names, never the values: `vercel env ls`. Every name above that is not marked Optional must be present for Preview, and for Production before going live, and so must each optional one the client chose to turn on.

## 8. Verify on a Preview deploy (Agent)

Open a PR in the site repo and let Vercel build the Preview. Before checking anything, confirm the Preview was built from the PR's latest commit: compare the deployment's commit in Vercel (or the site's build marker, such as a `build-sha` meta tag, if it has one) with the PR's head commit. Then check, and report each result with what you measured:

1. The site still builds and every existing page renders. The site's own checks (its gate or test script) pass.
2. `GET /a.js` returns the script, and the site's pages load it once.
3. In the Preview's browser console: `await window.__4saAnalytics.test()` returns `{ ok: true, status: 204 }`. With consent mode, accept the site's banner first; before that it returns `{ ok: false, status: 0 }`, and nothing is in `localStorage` or `sessionStorage` under `_4sa_`.
4. `/admin/` shows the sign-in card. Request a link for an allowed address. On Preview, read the link from the function log for `/admin/api/login` (Vercel, Deployments, the Preview, Functions logs), open it, and land on Summary.
5. Settings > Connections shows Tracking with a recent last event, Database connected, Email connected or "Not set up" on Preview, and Time zone "Set". The chip beside the title says "Preview data": a Preview deploy shows its own events, never production's.
6. Click a phone or email link on the Preview, wait a minute, pick **Today** in the period control, and see one Call or Email lead in Leads > All leads. The 7D, 28D and 90D periods end yesterday, so today's events show only under Today. Production figures never include preview events, and the tracker's test event from check 3 never shows anywhere.
7. An address not on the allowlist gets the same "If that address can sign in" message and no email.
8. `/admin` is not indexed: the page sends `noindex` (the `X-Robots-Tag` header from step 4 and the page's own meta), and `/admin` is not in the sitemap. A `Disallow: /admin` in `robots.txt` is optional.
9. **Page map** lists the site's pages, and its notes line does not say the sitemap could not be read (or, with Your site still the preview address, says the sitemap was not read and why).

If any check fails, fix it before asking to go live, or report it plainly.

## 9. Go live (Owner's yes, then Agent)

Ask the Owner for an explicit yes to go live on the production domain. Then:

1. Run the Production migration (step 3).
2. Confirm every setting from step 7 exists for Production, including email.
3. Merge the PR by the site's own rules, and wait for the production deploy.
4. Repeat checks 2 to 5 and 8 on the production domain. Sign in with a real allowed address; the link arrives by email. On launch day, pick **Today** to see the first events: the 7D, 28D and 90D periods end yesterday.
5. Report the production build marker (deploy id or commit sha) and the time tracking started, so the first days of data read correctly.

## 10. After launch

Known limit: some email security scanners open links to check them, which can use up a single-use sign-in link before the person clicks it. If someone reports that a fresh link says it has expired, ask them to request a new one; a confirm-button step is planned.

- Tell the client the dashboard address and who is on the allowlist.
- The privacy policy may need a line about first-party analytics (no cookies, no third parties, a random visitor id in the browser's storage). That is the client's wording; raise it, do not write it yourself. A policy that keeps analytics off until the visitor opts in needs consent mode (step 6, item 4).

## 11. Optimize: heatmaps and A/B tests (Agent)

Both live under **Optimize** in the dashboard menu, between Content and Page map. Both need the migration (step 3); until it runs, each page says it needs a database update and the tracker and collect keep working as before.

### Heatmaps

The tracker from step 6 records clicks and scroll depth on its own; nothing new goes in the site's layout.

- **Allow the dashboard to frame site pages.** The Heatmaps page shows the live page in a same-origin frame and draws the clicks over it. A site whose pages send `X-Frame-Options: DENY` or `Content-Security-Policy: frame-ancestors 'none'` refuses that, and the page says so. On the site's own pages (not on `/admin`), send `X-Frame-Options: SAMEORIGIN`, or `frame-ancestors 'self'` in the CSP, instead. Keep `/admin` as it is in step 4 (`frame-ancestors 'none'` and `DENY`): only the site pages change, and the dashboard's `default-src 'self'` already lets it frame them.
- **Sampling (optional).** On a busy site, record heat for a share of sessions with `data-heat-sample` on the tracker tag, from 0 to 1 (default 1, every session). `data-heat="off"` turns heat off and leaves pageviews and leads as they are:

  ```astro
  <script is:inline defer src="/a.js" data-endpoint="/api/a/collect" data-heat-sample="0.5"></script>
  ```

- **Retention.** Clicks and scroll depth are kept 90 days and purged by the daily cron (step 4). `ANALYTICS_HEAT_DAYS` (1 to 365) changes it.
- The dashboard's frame loads each page with `?_4sa_nt=1` and the frame name `_4sa_nt`. The tracker records nothing on such a page, or on any page the frame navigates to.

### A/B tests

A test splits visitors to one page (the control) between it and one or two variant pages the site builds itself. The split happens at the edge before the page loads, so there is no flicker, and the winner is the variant with the most counted leads per visitor.

The middleware is installed only while a test runs, and it matches only the page under test. Every request it matches pays for one middleware call (about 35 ms to first byte, measured on a live Preview with no test running), so it never runs on the whole site. An agent with a full agent key can do every step below; the agent tools say which.

1. **Build each variant page.** A variant is an ordinary page of the site, for example `/services-b` beside `/services`. Each one must:
   - answer 200 at its own path, with no redirect,
   - send `<meta name="robots" content="noindex">` (or an `X-Robots-Tag: noindex` header) and `<link rel="canonical" href="https://<domain>/services">` (the control's address),
   - stay out of the sitemap and out of every menu and internal link,
   - fire the same lead events as the control (step 6), so leads count the same way.
2. **Add the middleware in the same deploy.** Copy `analytics/edge/ab-middleware.ts` to `middleware.ts` at the root of the site repo (beside `package.json`, not in `src/`), and set its `config.matcher` to the control's path as the site serves it, for example `matcher: ['/services', '/services/']`. Keep `runtime: 'edge'`. The dashboard's test page and the `create_ab_test` tool show the exact line. A copy left with the placeholder matcher splits nothing. If the site already has a root middleware (`middleware.ts` or `middleware.js`; Vercel runs only one), do not add a second file: call this one from it first, as "A site that already has a middleware" in `analytics/edge/README.md` shows, and take the call out again when the test ends. On a site with consent mode (step 6, item 4), change the default export to `createMiddleware({ consentCookie: '_4sa_consent' })`: a visitor without that cookie gets the control and no cookie, and an assignment from before is removed. Do not add `middleware.ts` to step 2's update list: it is not part of a package update.
3. **Create the test** (Optimize, A/B tests, New test, or `create_ab_test`), then **Start** it once the variant page and the middleware are live on Production. `start_ab_test` reads the live pages first and refuses until they are right.
4. **Check the split.** After the first visits, the test page warns, and `get_ab_test` answers `split.ok: false`, when most visitors to the control are getting no version. That means the middleware is not matching the page: check the matcher and that the deploy is live.
5. **How it serves.** For a GET of the control's path, the middleware reads the visitor's cookie `_4sa_ab_<test id>` (90 days), or picks a variant by the split and sets it, then serves the control or rewrites to the variant's page at the same address. Crawlers and requests with `?_4sa_nt` always get the control, and so does a visitor without consent when `consentCookie` is set. It reads the running tests from the public `GET /admin/api/ab/active` (paths and splits only, cached 60 seconds at the edge and 30 seconds in memory, then refreshed in the background while the cached copy is used) with a 75 ms timeout that only a new instance's first request waits on. On any error or timeout it serves the control and sets no cookie.
6. **When it ends.** The page says Keep running, with what is missing, until one page is at least 95% likely to be best, each page has 100 visitors or more, and the test has run 7 days. Then, in one deploy, make the winning page the control in the site's code (move its content to the control path), remove the variant pages, and remove `middleware.ts` (or this page from its matcher when another test still runs). Declare winner in the dashboard. A test stopped without a winner removes the middleware the same way.

### Privacy line for the client

A line the client can paste into their privacy policy, if they want one:

> This site measures its own use with first-party analytics: pages viewed, where on a page people click, how far down a page they scroll, and, during a page test, which version of a page was shown, kept by a cookie for up to 90 days. It records no text you type, no form values, and no IP addresses, and shares nothing with third parties.

This line is for a site that does not keep form entries. A site that does uses the one in step 14 in its place.

## 12. Review comments (Agent)

The page map keeps the site's review in one place. For every page it shows the open comments, a review status (Draft, In progress, Ready for review, Live) and a client sign-off switch. The toolbar adds a filter for pages not yet approved, and an Open items button with a list to tick off. Everything is stored in the site's own database, attachment files included. Only people who can sign in to `/admin` see it or change it.

1. **Run the migration** (step 3). It adds the review tables. Until it runs, the page map shows no review parts and works as before.
2. **Name the approver and the open items (optional)** in `analytics/admin/config.js`:

   ```js
   review: {
     approver: 'Alex',                                    // the switch reads "Approved by Alex"; without it, "Approved by client"
     openItems: [{ title: 'Confirm opening hours', done: false }]
   }
   ```

   An item's tick is saved against its title. Renaming an item starts it unticked.
3. **Commenting on the site's own pages.** Add this loader to the site's layout, on every page, just before `</body>` (in Astro, write `<script is:inline>` so it stays inline):

   ```html
   <script>(function(w,d){if(!/(?:^|;\s*)a_review=1(?:;|$)/.test(d.cookie)||w.name==='_4sa_nt')return;var q=w.location.search,k='_4sa_review',m=/[?&]_4sa_review=1(?:&|$)/.test(q),s;if(!m&&/[?&]_4sa_nt=1(?:&|$)/.test(q))return;try{s=w.sessionStorage;if(m)s.setItem(k,'1');else m=s.getItem(k)==='1'}catch(e){}if(m){s=d.createElement('script');s.src='/admin/files/review.js';s.defer=true;d.head.appendChild(s)}})(window,document)</script>
   ```

   It loads the review tool (`/admin/files/review.js`) only in a tab opened from the page map's "Open the page to comment" link by someone signed in to `/admin`. Visitors, and signed-in people browsing the site directly, get nothing: the loader reads one cookie, stores nothing and requests nothing. In that tab, click a spot or select text to comment, press C as a shortcut, and attach up to 4 images or PDFs of 10 MB each.
   - Sign in at the site's own `/admin` (on its own domain) before opening pages to comment: the sign-in marks that domain's browser, so a dashboard opened on a preview or another address cannot open the review tool on the live site.
   - A site that sends a Content-Security-Policy with `script-src` needs the loader's hash (or the site's nonce) added to it, as for any inline script.

### Bringing review history from another tool

`analytics/db/import-review.mjs` reads one JSON file and adds what is not there yet. It is safe to run again. It prints how many rows of each kind it added and how many were already there, and never prints the database address:

```bash
DATABASE_URL=... node analytics/db/import-review.mjs export.json --site <name>
```

The file holds four lists. `--site` keeps only rows whose `site` field matches, for an export that holds several sites:

- `comments`: `{ id, page, anchor, body, author, viewport_width, resolved, resolved_at, deleted_at, created_at, attachments?: [{ id, filename, type, size }] }`
- `status`: `{ id, page, status, author, created_at }`, where `status` is `draft`, `in_progress`, `approved` or `live`
- `signoff`: `{ id, page, approved, author, created_at }`, where `page` is a page path or `/open-item/<slug>`
- `files`: `{ id, comment_id, filename, type, base64 }`, each an image (png, jpeg, gif, webp, heic) or a PDF, 10 MB at most

Include resolved and deleted comments: they keep the history and are never shown. Imported comments cannot be deleted from the dashboard, only resolved.

## 13. Review board and review site (Agent, with the owner's yes for settings)

The review board lists every open pull request of the site's repo, on the page map's Review board tab. The client opens a page that is not live yet, or a change to a live page, and comments on it with the same tool as step 12. The dashboard builds the review site itself: one extra deploy on a git branch called `review`, holding the live site plus every open pull request. It runs on the client's own GitHub and Vercel accounts, with nothing on a 4SA machine. Nothing here changes the live site or the main branch. Do this after step 12 works, and only for a site that wants it.

Every change to a setting below needs the Owner's yes, as in step 7. Refer to settings by name and never print a value. Work through these in order.

1. **Run the migration** (step 3) on the live site, before or with the update that brings this release. It adds the board's columns and tables. It is safe to run twice. Until it runs, the board and review comments do not load, and the routes answer that the migration is needed.
2. **Create a GitHub token**, on the GitHub account that is linked to the site's Vercel account. Vercel refuses to build commits from an author it does not recognise, and the dashboard's commits are authored by the token's account. Make it a fine-grained token, limited to one repo, with these permissions:
   - Pull requests: read
   - Commit statuses: read
   - Deployments: read
   - Contents: read and write

   Contents write is needed to move the `review` and `review-build` branches. The dashboard writes only those two. If the client's GitHub plan allows it, protect main as well. If GitHub later stops accepting the token, the board says so and nothing else breaks.
3. **Set three settings on Production.** `GITHUB_REPO` (as `owner/name`), `GITHUB_TOKEN` and `GITHUB_WEBHOOK_SECRET` (a long random string the Owner makes). The Owner pastes the values at the prompt, never into chat. Then check each one saved: `vercel env update` without `--yes` can end without saving and without an error. List the names and their dates, never the values, with `vercel api "/v10/projects/<project>/env?teamId=<team>" | jq '.envs[] | {key, target, updatedAt}'` and confirm each `updatedAt` is from the last few minutes. Redeploy Production afterwards, because a deploy reads its settings when it starts. Do the same after any later change to `GITHUB_TOKEN` or `GITHUB_WEBHOOK_SECRET`.
4. **Add the webhook** in the repo's GitHub settings. The payload URL is `https://<live domain>/admin/api/github`, on the exact host the site serves with no redirect, because GitHub does not follow redirects. The content type is `application/json` and the secret is the `GITHUB_WEBHOOK_SECRET` value. The events are Pull requests, Pushes and Deployment statuses. Then open Recent deliveries and check the first one answers 200.
5. **Set Vercel's Ignored Build Step**, so the intermediate `review-build` branch never deploys. In the project's Settings, Git, Ignored Build Step, use a custom command. Exit 0 skips the build and exit 1 builds. The command is:

   ```bash
   [ "$VERCEL_GIT_COMMIT_REF" = "review-build" ]
   ```

   If the project already has an Ignored Build Step command, combine the two so that if either one skips, the build skips. For example, `[ "$VERCEL_GIT_COMMIT_REF" = "review-build" ] || <existing command>`, where the existing command exits 0 to skip. This changes which branches build. It does not change the live site.
6. **The v0.17.0 review branch settings stand.** Create the `review` branch once by pushing it, so Vercel gives it its fixed branch address, `<project>-git-review-<team>.vercel.app`. Open that address in a signed-out browser. If it loads, even to a 404, it is reachable. If Vercel's own sign-in protection stops it, the Owner turns Vercel Authentication off for the project (Settings, Deployment Protection), or uses a plan or protection setting that leaves that address unprotected. A custom subdomain assigned to the `review` branch does not get around it: Standard Protection covers custom domains on preview branches as well, and on one site such a subdomain stayed behind Vercel's sign-in until protection was turned off for the project. Do not leave Vercel Authentication on in front of a client; the review site's own gate keeps it private. After changing any setting below, check it saved and redeploy, as in item 3. Then, in Vercel, Environment Variables:
   - `DATABASE_URL`, `ANALYTICS_SECRET`, `RESEND_API_KEY`, `ADMIN_EMAIL_FROM` and `ANALYTICS_ALLOWLIST`, each for the Preview environment and the git branch `review` only, with the same value as Production. `ANALYTICS_SECRET` must be the Production value. The CLI form, which prints nothing, is `vercel env add <NAME> preview review`.
   - `ANALYTICS_REVIEW_SITE=1` on `review` only. Never on Production or other Preview branches. Anything other than exactly `1` leaves the gate off.
   - `ANALYTICS_REVIEW_URL` on Production: the review site's address, with `https://` and no trailing path.
7. **Lead destinations stay off on `review`.** A form sent on the review site must never reach the real webhook, CRM or inbox. List the names on `review` with `vercel env ls` and confirm every lead destination (a webhook address, a CRM key, a form recipient) is unset there or holds a test endpoint. If the site's lead route forwards on every environment and a Preview value exists, fix that first, for ordinary previews too. Never send a test lead through the real form or webhook.
8. **Optional: page rules.** Pages under `src/pages/` are found on their own. For pages that come from a content collection, add rules to `analytics/review-pages.json`, which ships as `[]`. Each rule has a `files` glob and a `path`, where `:name` is the file name without its extension:

   ```json
   [{ "files": "src/content/blog/*.md", "path": "/blog/:name" }]
   ```

   A content file that no rule matches counts as a site-wide change. A change anywhere else under `src/` is a site-wide change too, and the card says "Site-wide change: review any page".
9. **Check the gate** with the curl checks below.
10. **Open a test pull request** that changes one page. Watch it reach the board, then the review site (about one deploy), then leave a comment on it. Close the pull request when done.

### How pages reach the board

Open a pull request, and it appears. Nobody queues a page and nobody runs a script. The webhook tells the dashboard, which reads the pull request, builds the review site and moves the card to "Ready to review". The card says why a pull request is not there yet, for example its preview is still building, or it clashes with another pull request. Pull requests from forks are never shown and never built, because the review deploy holds production settings. Shipping an approved page is still a pull request merged on the Owner's yes, as in step 9.

### Preview, What changed and moving cards

There is nothing new to set. Preview on a card opens its page on the review site, signed in, with what changed marked on the page; a Shipped card's Preview opens the live page. A click on a card opens its panel: what changed on each page, worked out on the live dashboard by comparing the live page with the review site's, then the pull request's commits and files from the GitHub token of item 2. Cards move by dragging them to another lane, or with Move to: Approved approves every page, On the review site takes the approvals off or resolves the open comments, and Needs changes adds a comment. Draft, Shipped and No page to review come from GitHub and take no drop.

### Verify before telling the client

Run these from a shell that is signed out of everything. `<review address>` is the review site, `<live domain>` the live site, `/some-page` any page the review site serves:

```bash
# 1. With no cookie, a page goes to sign in.
curl -sI https://<review address>/some-page
#    expect: 307, location: /admin/?next=/some-page (or /admin/?next=%2Fsome-page)
#    The 307 may say x-robots-tag: noindex (Vercel's own header on a .vercel.app address) or have no
#    x-robots-tag at all: Vercel does not add the gate's headers to a redirect. That is expected.
#    A 302 to https://vercel.com/sso-api means Vercel Authentication is on again in front of the review
#    site. Turn it off as in step 13, item 6, then run this again.

# 2. A wrong key gets the same answer.
curl -sI -H 'cookie: a_review_key=wrong' https://<review address>/some-page
#    expect: the same 307

# 3. robots.txt is gated too, like any page.
curl -sI https://<review address>/robots.txt
#    expect: 307 to /admin/?next=/robots.txt

# 4. The live site is untouched: no redirect and no noindex added.
curl -sI https://<live domain>/some-page
#    expect: 200 and no x-robots-tag from the gate
```

Pages that pass the gate say `x-robots-tag: noindex, nofollow`. Every review build checks this for you with the current key before it goes live, and a build that fails the check is not kept, so there is nothing to run by hand for it.

Then by hand, signed in as someone on the allowlist:

- On the live dashboard's Review board, press Preview on a card in Ready to review. It opens the page on the review address in a new tab, with the comment overlay on and what changed marked, with no second sign-in email.
- Leave a comment there. It shows on the page map labelled as a review comment, and the card's count goes up by one.
- Send a form on the review site only if its destination is a test one (step 7). Confirm nothing arrived at the real destination.
- Open the dashboard's Traffic for the review visit: it is stored as a preview visit and is not counted in the live figures.

## 14. Form entries (optional, with the client's yes)

The dashboard can show who sent each form: the name and company on the lead, and the message and answers when someone opens it. Submissions the spam filter blocked are listed on Leads, Forms, so a wrongly blocked person can be found. A site that skips this step works exactly as before.

What is kept: the name, company, message, up to 10 choice answers, the page and the time, for up to 90 days. Email addresses and phone numbers are taken out of every text before it is stored. That is pattern matching, so some ways of writing one, such as "dana at example dot com" or 7 digits in a row with no area code, get through. Never pass the form's email or phone field. Only the live site stores entries; a Preview stores nothing.

### Check these four things first

1. **The daily run works.** Old entries are deleted by the daily cron (step 4), so nothing is stored while `CRON_SECRET` is not set. Settings, Connections, Scheduled jobs shows a run from the last day on the live site.
2. **The form has 2 seconds to spare.** Saving gives up after 2 seconds. Add that to the longest the inbox and CRM calls can take, and keep the total under the time limit of the form's own function.
3. **How long the database keeps backups.** A deleted row stays in the host's backups for a time. In Neon, the project's settings show it as the restore window (history retention). Tell the client the number, since it adds to the 90 days.
4. **Who holds a full agent key.** Every full key, and `ANALYTICS_MCP_KEY`, can read entries through `get_lead_entries`, and what an agent reads goes to the company that runs its AI model. Settings, Connections, Agent access lists the keys; revoke the ones nobody needs. A read only key cannot read entries.

Then, in this order: run the migration (step 3), have the client approve the privacy line below and publish it, and only then deploy the two changes.

### The server

In the site's own form route, **after** the inbox and CRM delivery, so neither ever waits for this:

```ts
import { saveLeadEntry } from '../../../analytics/server/index.ts';

const saved = await saveLeadEntry(process.env, {
  ref: body.submissionId,            // the ID the browser made, a UUID
  status: 'accepted',                // or 'blocked_filter', 'blocked_turnstile', 'test'
  form: 'contact',                   // the same name the lead event sends as its target
  path: '/contact',                  // the page the form was sent from
  firstName, lastName, company, message,
  answers: [{ label: 'Budget', answer: budget }]
});
if (saved.reason) console.warn(`form entry: ${saved.reason}`);
```

- It never throws. Do not let its answer change what the visitor sees. Wait for it (`await`), because a Vercel function can stop once it has answered.
- `reason` is one fixed word and never holds what the person typed, so it is the only part to log: `not_production`, `no_cron` (set `CRON_SECRET`), `not_migrated` (run step 3), `bad_ref` (the ID is not a UUID), `bad_entry` (the status is not one of the four), `timeout`, `failed`, and `ref_reused` (the entry is stored, but the site used one ID for two people; see below).
- Call it for blocked submissions too: `blocked_filter` with the filter's `rule`, and `blocked_turnstile` when the bot check failed. A bot check row keeps no name, text or page.
- Never fire the lead event for a blocked submission. It is not a lead.
- Mark the team's own test submissions `test`. They never put a name on a lead, and agents do not see them.
- `deployment` and `layout` are optional: which version of the site and of the form was used, up to 64 letters, digits, dots, dashes and underscores.

### The browser

Make the ID when the form is sent, one for each submission. Never make it when the page is built or rendered: everyone who opens a prebuilt page would share it. Two people with one ID both lose their name on the lead (`ref_reused`).

```js
let submissionId;
async function send(fields) {
  // A retry after a failed send keeps the same ID. An old browser, or a page on plain http, has no randomUUID: the form
  // still sends and the lead still counts, without a name.
  submissionId = submissionId || crypto.randomUUID?.();
  const res = await fetch('/api/contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...fields, submissionId }) });
  if (!res.ok) return false;
  window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact', ref: submissionId } }));
  submissionId = undefined;                  // the next submission gets a new one
  return true;
}
```

When success is a redirect to a thank-you page, the lead is recorded there and not in `send`, or it would count twice. Hand the ID over in `sessionStorage`, never in the address. In `send`, put this in place of the `dispatchEvent` line, and redirect after the ID is cleared:

```js
try { sessionStorage.setItem('form-ref', submissionId || ''); } catch { /* storage is blocked: the lead counts, without a name */ }
```

On the thank-you page, in place of the line that is there now:

```js
let ref;
try {
  ref = sessionStorage.getItem('form-ref') || undefined;
  sessionStorage.removeItem('form-ref');     // used once, so a refresh does not send it again
} catch { /* storage is blocked: the lead counts, without a name */ }
window.dispatchEvent(new CustomEvent('analytics:lead', { detail: { kind: 'form', target: 'contact', ref } }));
```

### Confirm it on the live site

Do not send a test lead. Wait for the next real submission, pick **Today** as the period if it came in today (the other periods end yesterday), then check that Leads, All leads shows the name on that lead and Leads, Forms lists the entry as Accepted. If it lists the entry with no matching lead, the visitor's browser blocked the tracker, or they had not agreed to analytics. If there is no entry, the form route's log has the reason after "form entry:".

If a warning says old form entries are not being deleted, the daily run has not finished cleanly for 48 hours: check `CRON_SECRET` and the cron in `vercel.json`. Entries over 90 days old are not shown in the meantime.

When someone asks for their details to be deleted, open their entry and choose **Delete entry**. The inbox and the CRM are separate.

### Privacy line for a site that keeps form entries

Use this in place of the line in step 11, which says that no typed text is recorded and that nothing is shared with third parties. The first is no longer true, and the second is not true once an agent reads entries. The client approves the wording, and it is live before the site stores its first entry:

> This site measures its own use with first-party analytics: pages viewed, where on a page people click, how far down a page they scroll, and, during a page test, which version of a page was shown, kept by a cookie for up to 90 days. It records no IP addresses. When you send us a form, we keep your name, your company and what you wrote for up to 90 days, together with the pages you viewed on our site and how you found it, so we can review and improve our website. Before we store it, an automatic filter removes email addresses and phone numbers. Your full submission is also sent to our team.

If agents will read entries, ask the client whether the line should also say that AI tools help with the review.

## Updating an installed site

When asked to "pull the latest version of the analytics dashboard":

1. Read `analytics/VERSION` in the site, then read this repo's `CHANGELOG.md` from that version to the newest release. Note anything marked **Action needed** (a new setting, a new route, a migration, a change to the form hook).
2. Branch in the site repo, then replace the package, keeping the site's config:

   ```bash
   git clone --depth 1 --branch <newest tag> https://github.com/4th-street-agency/4sa-analytics-dashboard /tmp/4sa-analytics
   cp analytics/admin/config.js /tmp/site-analytics-config.js
   cp analytics/review-pages.json /tmp/site-review-pages.json 2>/dev/null || true
   rm -rf analytics && mkdir analytics && cp -R /tmp/4sa-analytics/core/. analytics/
   cp /tmp/site-analytics-config.js analytics/admin/config.js
   [ -f /tmp/site-review-pages.json ] && cp /tmp/site-review-pages.json analytics/review-pages.json
   echo "<newest tag>" > analytics/VERSION
   ```

3. Do each **Action needed** item from the changelog. New settings go to the Owner (step 7), new routes go in step 4's table.
4. Run the migration (step 3) for Preview, open the PR, and run every check in step 8 on the Preview.
5. Go live as in step 9. The Owner's yes is needed only when the changelog says so (for example a new setting or a migration); otherwise follow the site's own merge rules.
6. Report the old and new versions, the action items done, and the check results.
