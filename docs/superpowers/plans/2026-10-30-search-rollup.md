# Search Dashboard Rollup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This plan runs under /multitask: Workstream 0 first, then Workstreams 1 to 5 in parallel, then 6, then 7.

**Goal:** Carry the 4SA Search Dashboard's per-client features into the analytics package as an expanded AI search tab and a new Content tab, so the Search Dashboard can be sunset.

**Architecture:** Port the Search Dashboard's server logic into `core/server` as framework-free TypeScript (no Prisma, one parameterized statement at a time), rebuild its screens as page modules on the package's components, and run all scheduled work from one cron route with per-job leases. Workstream 0 lays down every shared seam (tables, routing, keys, job runner, page and check plumbing) so the feature workstreams touch disjoint files.

**Tech Stack:** TypeScript on Node 22 (`node --test`, PGlite), vanilla JS admin modules, Playwright plus axe-core for `check.mjs`, Neon Postgres, Vercel Cron. Outside APIs on the client's own keys: Google Search Console, Monid, DataForSEO, Firecrawl, PageSpeed Insights, Notion, OpenAI or Gemini embeddings.

**Spec:** `docs/superpowers/specs/2026-10-30-search-rollup-design.md` (approved 2026-10-30). Reference code: the Search Dashboard at `056d5e1`, read-only clone at `/private/tmp/claude-501/-Users-isaacwinters/ce78c996-f990-4fd2-9549-db3ef70004b0/scratchpad/search-dashboard` (re-clone with `gh repo clone 4th-street-agency/4sa-search-dashboard` if gone). "SD `x.ts`" below means `src/lib/x.ts` there. Brief format: the 4SA Hub file `4th-street/web/analytics-dashboard-package/prompts-calendar-spec.md`, section 2, "The brief".

## Global Constraints

- Repo rules (`AGENTS.md`): no client brand data; never print, paste or commit a secret value (settings by name only); no em dashes or en dashes in anything written for people; branches and PRs only; no merge to `main` and no tag without Isaac's yes.
- All work lands on `feat/search-rollup`. Each workstream works in its own worktree branch off it and opens a PR into it.
- Every check passes before any push: `cd core && npm run -s typecheck && npm test`, `node core/admin/smoke.mjs`, `node core/tracker/test.mjs`, `node core/admin/check.mjs <dir>`, with `ANALYTICS_TEST_MODULES=/Users/isaacwinters/Projects/ovw-web-analytics/node_modules` set inline. The tracker stays under its 3 KB gzip cap and is not touched.
- Keys are the client's. Each feature is off, with a locked card that names the setting, until its key is set. Never a 4SA or personal key.
- Failed outside calls are "no answer": stored with `ok = false`, never as absence, and left out of every share, score and detector.
- Handlers are `(request: Request, env: Env) => Promise<Response>`, wrapped in `guard()`, signed in via `sessionEmail()`, writes same origin and `application/json` only, refusals `{ ok: false, message, field? }`. Everyone signed in may read and write (one `can*` function per area in `permissions.ts`, returning true for any signed-in email).
- Every new table comes from `core/db/schema.sql` (idempotent). Before the migration runs, a new page says "Run the database migration" and every other page works (Postgres `42P01` maps to `503`).
- One function run is about 300 seconds. Long work runs in batches under a lease and continues itself (Workstream 0, Task 3).
- Paid features show spend against a cap. DataForSEO calls per month: `ANALYTICS_DATAFORSEO_MONTHLY_CALLS`, default `200`. Monid: `ANALYTICS_MONID_MONTHLY_CAP`, default `5` (dollars).
- Browser checks are headless only. Every new page: axe 0 violations in light and dark, no sideways scroll at 390 and 320, targets at least 24px, keyboard reachable, Escape closes sheets.
- Copy is plain, sentence case, no dashes; numbers use `toLocaleString('en-US')`.

## Review Focus

- **A key that is set but wrong** (revoked Google grant, bad DataForSEO login, Notion integration not shared with the database): the page shows the provider's error in the Connections row and on the page, the job records a failed run, nothing reads as zero. Pinned in W1 Task 2, W3 Task 1, W2 Task 5.
- **A brand new site with no Search Console data yet** (property connected, 0 rows): every Content page renders an empty state, detectors raise nothing, the score omits search instead of scoring it 0. Pinned in W1 Task 3, W2 Task 1, W5 Task 2.
- **The cron firing while a job is still running, or two Run now clicks**: the lease holds, the second call does nothing and says so. Pinned in W0 Task 3, W4 Task 2.
- **Spend hitting its cap mid-batch**: work stops before the call that would pass it, the page says the cap is reached, the cap resets on the 1st in the site's time zone. Pinned in W0 Task 2, W3 Task 1.
- **Hostile or odd text from outside sources** (HTML in page titles from a crawl, very long URLs, non-Latin queries): escaped everywhere, wrapped not overflowing, stored truncated. Pinned in W1 Task 3, W4 Task 1.

---

## File map

| Area | Server (core/server) | Admin (core/admin/files) | Tests |
|---|---|---|---|
| W0 seams | `router.ts`, `jobs.ts`, `keys.ts`, `seal.ts`, `spend.ts`; edits to `shared.ts`, `status.ts`, `index.ts`, `prompts.ts`, `permissions.ts`; `core/db/schema.sql` | `proto-app.js` (TREE, `Proto.addPages`, page loaders), `admin-data.js` (`Proto.get`, `Proto.write`), `page-settings.js` (rows from status), `index.html` (script tags) | `test/router.test.ts`, `test/jobs.test.ts`, `test/keys.test.ts`; `admin/checks/` and `admin/fixtures/` plumbing in `check.mjs` and `smoke.mjs` |
| W1 Search Console | `gsc.ts`, `google.ts` | `page-content-search.js` | `test/gsc.test.ts`, `admin/checks/search.mjs`, `admin/fixtures/search.mjs` |
| W2 Suggestions | `detect.ts`, `gaps.ts`, `measure.ts`, `brief.ts`, `notion.ts` | `page-content-suggestions.js` (Suggestions, Calendar) | `test/gaps.test.ts`, `test/notion.test.ts`, `admin/checks/suggestions.mjs`, `admin/fixtures/suggestions.mjs` |
| W3 Keywords and competitors | `dataforseo.ts`, `keywords.ts`, `topics.ts`, `competitors.ts` | `page-content-keywords.js` (Keywords, Competitors) | `test/keywords.test.ts`, `test/competitors.test.ts`, `admin/checks/keywords.mjs`, `admin/fixtures/keywords.mjs` |
| W4 Health and audit | `firecrawl.ts`, `pagespeed.ts`, `health.ts`, `audit.ts` | `page-content-health.js`, `page-ai-audit.js` | `test/health.test.ts`, `test/audit.test.ts`, `admin/checks/health.mjs`, `admin/fixtures/health.mjs` |
| W5 AI extras, score, index | `answers.ts` (competitors named, divergence, tone, prompt ideas), `score.ts`, `embed.ts`, `content-index.ts`; small edits to `prompts.ts` read paths | `page-ai.js` (Target prompts extras only) | `test/answers.test.ts`, `test/score.test.ts`, `test/content-index.test.ts`, `admin/checks/ai-extras.mjs` |
| W6 Agent access | `mcp.ts` | none | `test/mcp.test.ts` |
| W7 Integration | none new | `page-content.js` (Content summary), `page-ai.js` summary | `admin/checks/content-summary.mjs`; docs |

`schema.sql`, `router.ts`, `keys.ts`, `jobs.ts` registrations, `TREE` and `index.html` are written once in W0. Later workstreams only fill in modules W0 already names; a workstream that needs a schema change asks the lead instead of editing `schema.sql`.

---

## Workstream 0: Shared seams (runs first, alone)

### Task 0.1: Tables for every workstream

**Files:**
- Modify: `core/db/schema.sql` (append)
- Test: `core/test/schema.test.ts` (create)

**Interfaces:**
- Produces these tables (every column `NOT NULL` unless marked `?`; `id bigserial` unless noted; all timestamps `timestamptz`):
  - `a_google` (`id int PK CHECK (id = 1)`, `property text?`, `grant_sealed text?`, `granted_by text?`, `granted_at?`, `error text?`): the Search Console connection. Seed row `id = 1`.
  - `a_gsc_rows` (`day date`, `query text`, `page text`, `device text`, `clicks int`, `impressions int`, `ctr real`, `position real`; `PRIMARY KEY (day, query, page, device)`), index on `(page, day)`.
  - `a_jobs` (`id text PK`, `lease_until?`, `last_run_at?`, `last_ok_at?`, `runs_today int DEFAULT 0`, `runs_day date?`, `note text?`, `error text?`).
  - `a_spend` (`provider text`, `month text` (YYYY-MM in site tz), `units int DEFAULT 0`, `micro bigint DEFAULT 0`; `PRIMARY KEY (provider, month)`).
  - `a_alerts` (`kind text`, `identity text UNIQUE`, `detected_at`, `detail jsonb`, `gap_id bigint?`).
  - `a_gaps` (`kind text`, `title text`, `summary text`, `evidence jsonb DEFAULT '{}'`, `priority text DEFAULT 'p2' CHECK (priority IN ('p1','p2','p3'))`, `status text DEFAULT 'suggested' CHECK (status IN ('suggested','in_progress','published','dismissed'))`, `path text?`, `target_date date?`, `notion_page_id text?`, `published_url text?`, `published_at?`, `measure_after?`, `measured_at?`, `verdict text? CHECK (verdict IN ('improved','no_change','declined','inconclusive'))`, `impact jsonb?`, `brief_md text?`, `created_by text`, `created_at`, `updated_at`).
  - `a_keywords` (`keyword text PK`, `volume int?`, `difficulty int?`, `cpc real?`, `intent text?`, `fetched_at`), `a_keyword_targets` (`keyword text PK`, `action text CHECK (action IN ('write','improve'))`, `page text?`, `position real?`, `impressions int?`, `topic text?`, `status text DEFAULT 'open' CHECK (status IN ('open','rejected','done'))`, `refreshed_at`).
  - `a_competitors` (`domain text PK`, `name text`, `aliases text[] DEFAULT '{}'`, `added_by text`, `added_at`), `a_competitor_snapshots` (`domain text`, `taken_at`, `organic_keywords int?`, `organic_traffic int?`, `top_keywords jsonb?`), `a_authority` (`domain text PK`, `rank int?`, `backlinks int?`, `referring_domains int?`, `fetched_at`).
  - `a_site_issues` (`kind text`, `url text`, `severity text`, `detail jsonb`, `first_seen`, `last_seen`, `resolved_at?`; `UNIQUE (kind, url)`), `a_pagespeed` (`url text`, `strategy text`, `taken_at`, `performance int?`, `lcp_ms int?`, `cls real?`, `inp_ms int?`, `error text?`).
  - `a_audits` (`domain text`, `status text CHECK (status IN ('queued','running','done','failed'))`, `step text?`, `progress int DEFAULT 0`, `result jsonb?`, `cost_micro bigint DEFAULT 0`, `created_by text`, `created_at`, `finished_at?`, `error text?`), `a_audit_pages` (`audit_id bigint`, `url text`, `pillars jsonb`, `score int`).
  - `a_scores` (`day date PK`, `score int`, `parts jsonb`).
  - `a_content_chunks` (`url text`, `chunk int`, `text text`, `model text`, `embedding real[]`, `indexed_at`; `PRIMARY KEY (url, chunk)`). No pgvector: similarity is computed in TypeScript.
  - `a_mcp_calls` (`tool text`, `called_at`, `ok bool`): a log for the Connections row.
  - `a_notion` (`id int PK CHECK (id = 1)`, `database_id text?`, `database_title text?`, `title_prop text?`, `status_prop text?`, `date_prop text?`, `url_prop text?`, `error text?`): the chosen Notion database and its mapped properties. Seed row `id = 1`.

- [ ] **Step 1: Write the failing test** `schema.test.ts`: `test('every rollup table exists after the migration and the migration runs twice', ...)` that runs `newDb()`, asserts each table name above is in `information_schema.tables`, then runs `migrate(q)` again with no error, and asserts `a_google` and `a_notion` have exactly one row each.
- [ ] **Step 2: Run** `cd core && node --test test/schema.test.ts`. Expected: FAIL, tables missing.
- [ ] **Step 3: Append the tables** to `schema.sql` with a comment block per area, one statement per block, no semicolons inside a statement at a line end.
- [ ] **Step 4: Run** the test and the whole suite. Expected: PASS, nothing else changes.
- [ ] **Step 5: Commit** `schema: tables for the Search Dashboard rollup`.

### Task 0.2: Keys, sealing and spend

**Files:**
- Create: `core/server/keys.ts`, `core/server/seal.ts`, `core/server/spend.ts`
- Modify: `core/server/shared.ts` (Env names), `core/server/status.ts` (rows from `keys.ts`), `core/server/prompts.ts` (use `spend.ts` for Monid)
- Modify: `core/admin/files/page-settings.js`, `core/admin/files/admin-data.js` (Connections rows come from a generic `modules` list)
- Test: `core/test/keys.test.ts`

**Interfaces:**
- `Env` gains: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `ANALYTICS_DATAFORSEO_MONTHLY_CALLS`, `FIRECRAWL_API_KEY`, `PAGESPEED_API_KEY`, `NOTION_TOKEN`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANALYTICS_MCP_KEY` (all `string | undefined`).
- `keys.ts`: `type ModuleId = 'monid' | 'google' | 'dataforseo' | 'firecrawl' | 'pagespeed' | 'notion' | 'embeddings' | 'mcp'`; `configured(env: Env, id: ModuleId): boolean`; `MODULES: Array<{ id: ModuleId; name: string; env: string[]; optional: true; uses: string }>` (`uses` is one plain sentence: what the key turns on); `moduleStatus(env, q): Promise<Array<{ key: ModuleId; name; ok; configured; detail }>>`. PageSpeed is `configured` always (works keyless) and says "Without a key, at low volume" when unset. Google is configured when both OAuth settings are set AND `a_google.grant_sealed` is set; detail names the property and who connected it, or `a_google.error`.
- `seal.ts`: `seal(env: Env, plain: string): string` and `unseal(env: Env, sealed: string): string | null` with AES-256-GCM, key `HMAC-SHA256(secretKey(env), 'seal')`, output `v1.<iv b64url>.<tag b64url>.<data b64url>`; `unseal` returns null on any tamper.
- `spend.ts`: `monthOf(env: Env): string` (YYYY-MM in `timezone(env)`); `spent(q, env, provider): Promise<{ units: number; micro: number }>`; `record(q, env, provider, units, micro): Promise<void>` (upsert add); `canSpend(q, env, provider, units, micro): Promise<boolean>` against `ANALYTICS_DATAFORSEO_MONTHLY_CALLS` (units, provider `dataforseo`) or `ANALYTICS_MONID_MONTHLY_CAP` (micro, provider `monid`). Prompts' existing per-run sums stay the source for its own page; `record` is added alongside so all Monid spend (prompts, audit, tone) shares one cap.
- `/admin/api/status` returns `modules: [...]` from `moduleStatus`, and keeps `monid` for PR 24's page. `normStatus` in `admin-data.js` adds one Connections row per module; `page-settings.js` renders them with "Optional `NAME`" or "Uses `NAME`" and Off as a neutral pill, as the Monid row does now.

- [ ] **Step 1: Write the failing tests** in `keys.test.ts`: `seal and unseal round trip, and a changed byte returns null`; `configured: each module is off until its settings are set, PageSpeed is always on, Google also needs a stored grant`; `canSpend: DataForSEO stops at 200 calls by default and at the setting when set; the month rolls over on the 1st in the site time zone` (clock at 2026-10-31T23:30 America/Chicago and 2026-11-01T06:00Z); `status lists every module by name and never returns a value` (set every key to a sentinel string and assert the response body does not contain it).
- [ ] **Step 2: Run** `node --test test/keys.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules and the Env names. Route Monid spend in `prompts.ts` `runJobs` through `canSpend`/`record` as well as its own cap check.
- [ ] **Step 4: Update** `admin-data.js` `normStatus` and `page-settings.js`; update the Connections expectation in `test/admin-contract.test.ts` to the module keys.
- [ ] **Step 5: Run** the suite, smoke and check. Expected: PASS; Settings > Connections shows one row per module.
- [ ] **Step 6: Commit** `keys, sealing and spend for the rollup modules`.

### Task 0.3: One cron route with jobs and leases

**Files:**
- Create: `core/server/jobs.ts`
- Modify: `core/server/prompts.ts` (its sweep becomes a job; the bearer-GET path is removed)
- Test: `core/test/jobs.test.ts`

**Interfaces:**
- `jobs.ts`: `interface Job { id: string; every: 'daily' | 'weekly' | 'continuous'; enabled(env: Env): boolean; run(ctx: { q: Query; env: Env; request: Request; deadline: number }): Promise<{ more: boolean; note?: string }> }`; `registerJob(job: Job): void`; `cron(request: Request, env: Env): Promise<Response>`.
- `cron`: `GET` with `Authorization: Bearer <CRON_SECRET>` (timing-safe compare; `401` otherwise, and when `CRON_SECRET` is unset). For each registered job in registration order that is enabled and due (daily: `last_ok_at` before today in site tz; weekly: 7 days; continuous: `more` was true last time), take the lease (`UPDATE a_jobs SET lease_until = now + 330s WHERE id = $1 AND (lease_until IS NULL OR lease_until < now)`), run it with `deadline = start + 240_000`, store `last_run_at`, `last_ok_at` (when no throw), `note`, `error` (message only), release the lease. If any job returned `more: true` and `runs_today < 12`, call its own URL once more with the same bearer (`fetch`, not awaited past 2 seconds) and increment `runs_today`. Answer `{ ok: true, ran: [{ id, more, note, error }], chained: boolean }`.
- Job order (registered by each module at import, W0 registers stubs that return `{ more: false, note: 'Not built yet' }` until the owning workstream replaces them): `gsc-sync` (W1), `prompts` (PR 24 sweep), `detect` (W2), `notion-watch` (W2), `measure` (W2), `health` weekly (W4), `audit` continuous (W4), `score` (W5), `content-index` weekly (W5).
- Vercel cron path becomes `/admin/api/cron`, schedule `0 13 * * *`.

- [ ] **Step 1: Write the failing tests** in `jobs.test.ts`: `a wrong or missing bearer is 401, and no CRON_SECRET means no run`; `a daily job runs once a day in the site time zone`; `a held lease skips the job and says so`; `more: true chains once more, up to 12 runs a day, then waits for tomorrow` (inject `env.fetch` and count self-calls); `a job that throws records its error and the next job still runs`; `the prompts sweep now runs as the prompts job` (port the existing sweep test from `prompts.test.ts` to call `cron`).
- [ ] **Step 2: Run** `node --test test/jobs.test.ts test/prompts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `jobs.ts`; move `sweep()` from `prompts.ts` into a registered `prompts` job; keep its lease column in `a_prompt_settings` or move it to `a_jobs` (builder's choice, one lease only).
- [ ] **Step 4: Run** the suite. Expected: PASS.
- [ ] **Step 5: Commit** `one cron route: jobs with leases that continue themselves`.

### Task 0.4: One API route for everything new

**Files:**
- Create: `core/server/router.ts`
- Modify: `core/server/index.ts` (export `handle`), `INSTALL.md` step 4, `core/server/README.md`
- Test: `core/test/router.test.ts`

**Interfaces:**
- `router.ts`: `ROUTES: Record<string, (request: Request, env: Env) => Promise<Response>>` keyed by the path after `/admin/api/`; `handle(request: Request, env: Env): Promise<Response>` returns `404 { ok: false, message: 'No such route.' }` for an unknown path. W0 fills: `cron` (jobs), `prompts` (PR 24), and stubs that answer `503 { ok: false, message: 'Not built yet.' }` for: `google/connect`, `google/callback`, `content/search`, `content/suggestions`, `content/calendar`, `content/keywords`, `content/competitors`, `content/health`, `content/summary`, `ai/audit`, `ai/answers`, `mcp`. Each workstream replaces its stubs by adding its import and entry; nothing else in `router.ts` changes.
- Install: one catch-all route file serves every path in `ROUTES`. Astro: `src/pages/admin/api/[...path].ts` exporting `GET`, `POST`, `PUT`, `DELETE` that call `handle(request, process.env)`. Plain Vercel functions: `api/admin/[...path].ts` with the same body. Existing per-route files keep working; a specific file wins over the catch-all.

- [ ] **Step 1: Write the failing test** `router.test.ts`: `known paths reach their handler, unknown paths are 404, and a nested path such as google/callback resolves`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** `router.ts` and the export; write the INSTALL step 4 change (catch-all file, both forms) and the server README route table.
- [ ] **Step 4: Run** the suite. Expected: PASS.
- [ ] **Step 5: Commit** `one catch-all API route for the rollup`.

### Task 0.5: Pages, loaders and check plumbing

**Files:**
- Modify: `core/admin/files/proto-app.js`, `core/admin/files/admin-data.js`, `core/admin/index.html`, `core/admin/smoke.mjs`, `core/admin/check.mjs`
- Create: `core/server/content-index.ts` stub exporting `similar(q, env, text: string, k: number): Promise<Array<{ url: string; score: number }>>` that returns `[]`, so W2's briefs can call it before W5 replaces the body.
- Create (stubs, each registering its pages with a "Not built yet" card): `page-content.js`, `page-content-search.js`, `page-content-suggestions.js`, `page-content-keywords.js`, `page-content-health.js`, `page-ai-audit.js`
- Create: `core/admin/checks/README.md`, `core/admin/fixtures/README.md`

**Interfaces:**
- `TREE`: AI search kids become `[['referrals', 'AI referrals'], ['prompts', 'Target prompts'], ['audit', 'AI audit']]`. New group after AI search, before site pages and the separator: `{ id: 'content', icon: 'page', label: 'Content', kids: [['search', 'Search Console'], ['keywords', 'Keywords'], ['competitors', 'Competitors'], ['health', 'Site health'], ['suggestions', 'Suggestions', 'acc'], ['calendar', 'Calendar']] }`. The Suggestions badge is the count of open suggestions.
- `Proto.addPages(group: string, { summary?, pages?: Record<string, (ctx) => string>, hydrate?: (root, ctx) => void, load?: (page: string | null) => Promise<unknown> | null })`: merges into `P.pages[group]`; several files may add to one group; hydrate functions all run. `load(page)` returns the page's data promise (or null for none); the router awaits it like the prompts read, puts the answer in `ctx.x` (null after a failure, with `Proto.loadError(group, page)` giving the HTTP status), and treats every `content/*` page and `ai/audit` as timeless (no period, no freshness line, no `/data` read). The Content summary also reads `/data` (it shows engaged visits).
- `admin-data.js`: `Proto.get(path: string, { force?: boolean }): Promise<any>` cached 30 seconds per path, rejecting with `HttpError`; `Proto.write(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<{ ok, status, message, field, body }>` that drops the `Proto.get` cache for paths under the same first two segments. PR 24's `Proto.prompts` keeps working on top of these.
- `index.html`: script tags for the six new files, after `page-ai.js` and before `page-settings.js`.
- `check.mjs`: after its own sections, imports every `core/admin/checks/*.mjs` in name order and calls `await mod.run(H)` with `H = { open, ok, BASE, OUT, AXE, errors, json }`; `mockApi` first offers each request to every loaded module's optional `mock(ep, req, url, s, json)`, using the first non-undefined answer.
- `smoke.mjs`: `SUBS` gains the new pages; for each `core/admin/fixtures/*.mjs` it imports `shapes(): Array<[name, { group, page, x }]>` and builds that page with `ctx.x` set, applying the same bad-output rules (no `undefined`, `NaN`, `[object Object]`, dashes, `null`).

- [ ] **Step 1: Write the failing check** `core/admin/checks/00-plumbing.mjs`: opens `#/content` and every Content and AI audit page at 1440; asserts the menu order (Summary, Leads, Traffic, AI search, Content, Settings), that each page shows its title and no period control, and that `/admin/api/data` is not requested on `content/search`. Expected before Step 3: the run fails because the group does not exist.
- [ ] **Step 2: Run** `node core/admin/check.mjs <dir>`. Expected: FAIL on the plumbing checks only.
- [ ] **Step 3: Implement** the `TREE` entries, `addPages`, loaders, `Proto.get`/`Proto.write`, the six stub modules, the script tags and the check and smoke plumbing.
- [ ] **Step 4: Run** every gate. Expected: all pass, including PR 24's section 12.
- [ ] **Step 5: Commit** `content group, page loaders and per-workstream check plumbing`; push `feat/search-rollup`.

---

## Workstream 1: Search Console (after W0)

Owns: `core/server/google.ts`, `core/server/gsc.ts`, `page-content-search.js`, `test/gsc.test.ts`, `admin/checks/search.mjs`, `admin/fixtures/search.mjs`, and the `google/*` and `content/search` router entries and the `gsc-sync` job.

### Task 1.1: Connect Search Console

**Interfaces:**
- `google.ts`: `connect(request, env)` (`GET google/connect`, signed in): redirect to Google's consent screen for scope `https://www.googleapis.com/auth/webmasters.readonly`, `access_type=offline`, `prompt=consent`, redirect URI `https://<request host>/admin/api/google/callback`, `state` = HMAC of the session email and a 10 minute expiry (`keyedHash(env, 'oauth', ...)`). `callback(request, env)` (`GET google/callback`, signed in, state checked): exchange the code, `seal` the refresh token into `a_google.grant_sealed`, list the user's Search Console sites and store the one matching the site's domain (`sc-domain:<domain>` first, then `https://<domain>/`, then `https://www.<domain>/`) in `a_google.property`, then redirect to `/admin#/content/search`. No match stores the grant and an `error` naming the sites the user can see. `accessToken(q, env): Promise<string | null>` refreshes from the sealed grant; a `400 invalid_grant` sets `a_google.error` to "The Google grant was revoked or expired. Connect Search Console again." and returns null.
- Disconnect: `DELETE content/search?grant=1` clears the grant (signed in, same origin).

- [ ] **Step 1: Write the failing tests** in `gsc.test.ts` with Google mocked through `env.fetch`: `connect redirects with offline access, the readonly scope and a state that only this session can use`; `callback refuses a bad or expired state`; `callback seals the token and picks the sc-domain property over the URL ones`; `no matching property stores an error listing what the user can see`; `a revoked grant is reported as such, and nothing reads as zero`.
- [ ] **Step 2: Run** `node --test test/gsc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `google.ts` and its router entries.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `Search Console: connect on the client's own Google app`.

### Task 1.2: Sync

**Interfaces:**
- `gsc.ts`: `syncJob: Job` (id `gsc-sync`, daily, enabled when `configured(env, 'google')`), porting SD `gsc/sync.ts`: re-pull the trailing 7 days every run (Google revises the last 2 to 3), dimensions `date, query, page, device`, 25,000 rows per request with `startRow` paging, upsert into `a_gsc_rows`. First run backfills 16 months in 31 day batches, newest first, returning `more: true` until done. After each run, delete rows older than 16 months. Rows with the anonymized empty query are stored with `query = ''`.

- [ ] **Step 1: Write the failing tests**: `the first sync backfills newest first in batches and says more until 16 months are in`; `a daily sync re-pulls 7 days and overwrites revised rows`; `paging follows startRow past 25,000 rows`; `rows older than 16 months are pruned`; `a Google error records a failed run and keeps the rows already stored`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** and register the job (replacing the W0 stub).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `Search Console: daily sync with a 16 month backfill`.

### Task 1.3: The Search Console page

**Interfaces:**
- `GET content/search?days=28|90|365` (default 28): `{ ok, connected, property, error, lastSyncAt, totals: { clicks, impressions, ctr, position, prev: {...} }, byDay: [clicks...], queries: [[query, clicks, impressions, ctr, position, positionChange]], pages: [[page, clicks, impressions, ctr, position]], devices: [[device, clicks, impressions]], movers: { up: [...], down: [...] } }`, porting SD `gsc/queries.ts`. Position is impression-weighted. Movers compare the window with the one before, with SD's floors (50 impressions).
- `page-content-search.js`: not connected: a locked card with "Connect Search Console" (a link to `/admin/api/google/connect`), what it needs (the two OAuth settings, an app set to "In production", a Google user with access to the property). Connected: highlights line, tiles (Clicks, Impressions, CTR, Average position, with deltas), clicks by day, a range segment (28, 90, 365 days) inside the page, Queries and Pages tables, movers, and a Disconnect control in a note.

- [ ] **Step 1: Write the failing tests**: server `the page shape on seeded rows matches hand-computed totals, weighted position and movers`; `a connected property with no rows answers zeros and empty lists, not an error`. Fixture `fixtures/search.mjs` shapes: not connected, connected empty, connected with data, revoked. Check `checks/search.mjs`: locked state names both settings; data state shows four tiles and both tables; range segment refetches with `days=90`; a 300 character query wraps without sideways scroll at 320; axe light and dark.
- [ ] **Step 2: Run** tests, smoke and check. Expected: FAIL on the new items.
- [ ] **Step 3: Implement** the endpoint and the page.
- [ ] **Step 4: Run** every gate. Expected: PASS.
- [ ] **Step 5: Commit** `Search Console page`; open the W1 PR into `feat/search-rollup`.

---

## Workstream 2: Suggestions, calendar, briefs, Notion, impact (after W0)

Owns: `detect.ts`, `gaps.ts`, `measure.ts`, `brief.ts`, `notion.ts`, `page-content-suggestions.js`, its tests, check and fixtures, the `content/suggestions` and `content/calendar` router entries and the `detect`, `notion-watch` and `measure` jobs. Reads `a_gsc_rows` and `a_prompt_runs` and `a_site_issues` and `a_keyword_targets` directly; does not import W1, W3 or W4 modules.

### Task 2.1: Detectors raise suggestions

**Interfaces:**
- `detect.ts`, porting SD `alerts/detect.ts` and `alerts/persist.ts`: `detectAll(q, env): Promise<Detected[]>` with `Detected = { kind: 'ranking-drop' | 'gsc-hilo' | 'citation-loss' | 'engine-failure' | 'site-issue' | 'keyword-target'; identity: string; title: string; summary: string; evidence: object; priority: 'p1' | 'p2' | 'p3'; path?: string }`. Constants from SD: `MIN_IMPRESSIONS = 50`, `MIN_POSITION_DROP = 3`, `RANK_CEILING = 20`; high impressions low CTR: CTR below half the site's average at that position band, with the same floor. Citation loss compares the latest two ok answers per prompt and engine on `cited` (failed answers ignored). Engine failure: 3 failed answers in a row for one engine. Site issues: open `a_site_issues` with severity `high`. Keyword targets: open `write` targets with the highest volume, top 5.
- `detectJob: Job` (`detect`, daily): writes each new identity to `a_alerts` and opens one `a_gaps` row per new identity (status `suggested`); an identity already alerted is not raised again until its gap is closed and 28 days pass.

- [ ] **Step 1: Write the failing tests** in `gaps.test.ts`, seeding `a_gsc_rows` and `a_prompt_runs` directly: `a query that fell 4 places with 60 impressions raises a ranking drop; 2 places or 40 impressions does not`; `a query past position 20 never raises`; `citation loss ignores a failed answer between two cited ones`; `three failures in a row raise an engine failure`; `the same finding is not raised twice`; `an empty site raises nothing`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** and register the job.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `suggestions: detectors port`.

### Task 2.2: The suggestions board and calendar

**Interfaces:**
- `gaps.ts`, porting SD `gaps/flow.ts` and `calendar/month.ts`: `GET content/suggestions` `{ ok, gaps: [...], counts: { suggested, in_progress, published, dismissed } }`; `POST content/suggestions` `{ title, summary?, path?, priority? }` (manual, kind `manual`); `PUT content/suggestions?id=` with any of `{ status, priority, title, summary, path, target_date, published_url }`; `DELETE` dismisses (status `dismissed`, never deletes). Setting `published` sets `published_at` and `measure_after = published_at + 21 days`. `GET content/calendar?month=YYYY-MM` `{ ok, month, days: [{ day, gaps: [...] }] }` of target dates.
- `page-content-suggestions.js`: Suggestions page: board by status (Suggested, In progress, Published, Dismissed hidden by default), each card with kind, title, evidence summary, priority, target date, and actions (Brief, Schedule, Start, Published, Dismiss). Calendar page: month grid with previous and next, cards on their target dates, Schedule from a card. Phones: board becomes a list grouped by status; calendar becomes an agenda list.

- [ ] **Step 1: Write the failing tests**: server `a manual suggestion moves through the statuses and publishing sets the measure date 21 days on`; `dismiss keeps the row`; `the calendar month lists target dates in the site time zone`. Check: board by keyboard (open a card, Start, Schedule a date, Published), calendar month navigation, agenda at 390 and 320, axe light and dark.
- [ ] **Step 2 to 4:** run, implement, run.
- [ ] **Step 5: Commit** `suggestions board and calendar`.

### Task 2.3: Impact measurement

**Interfaces:**
- `measure.ts`, porting SD `measure/impact.ts`: `measureJob: Job` (`measure`, daily): for each published gap past `measure_after` with a `path`, compare the 28 days before `published_at` and the 28 days from `measure_after - 28` to `measure_after` in `a_gsc_rows` for that page. Constants: `MEASURE_DELAY_DAYS = 21`, `WINDOW_DAYS = 28`, `MIN_IMPRESSIONS = 30`, `MATERIAL_CHANGE = 0.1`, `MATERIAL_POSITION = 1.0`. Verdict `inconclusive` under the floor; stored in `verdict` and `impact`, never recomputed.

- [ ] **Step 1: Write the failing tests**: `a page whose clicks rose 20% with 100 impressions before is improved`; `a 5% change is no change`; `under 30 impressions before is inconclusive`; `a measured gap is not measured again`.
- [ ] **Step 2 to 4:** run, implement, run.
- [ ] **Step 5: Commit** `impact measurement`.

### Task 2.4: Briefs

**Interfaces:**
- `brief.ts`: `briefFor(q, env, gapId: number): Promise<string>` returning Markdown with the seven sections of the brief in the prompts spec (goal; who ranks or is cited now; what the answers or results say; brands named; the page to build: path, working title, pages to link from and to; facts to use: a slot for the team; done means), filled from the gap's evidence, `a_gsc_rows` for the page and query, the latest answers for a prompt-based gap, the sitemap paths (via the site's own `/sitemap.xml`, fetched server side from the request host), and pages to link from `similar(q, env, text, 5)` in `content-index.ts` (a stub returning `[]` until W5 lands). The brief tells the agent to follow the site repo's AGENTS.md and CLAUDE.md and to use no em dashes. Stored in `a_gaps.brief_md`.
- `GET content/suggestions?id=&brief=1` returns `{ ok, markdown }`. The page has Copy brief and Download `brief-<slug>.md`.

- [ ] **Step 1: Write the failing tests**: `a ranking-drop brief names the query, the page, its before and after numbers and the seven headings in order`; `a brief never contains an em or en dash`; `a brief for a gap with no evidence still renders the headings with "Not known yet"`.
- [ ] **Step 2 to 4:** run, implement, run. Check: Copy and Download from a card.
- [ ] **Step 5: Commit** `briefs`.

### Task 2.5: Push to Notion and read back

**Interfaces:**
- `notion.ts`, porting SD `notion/adapter.ts` and `notion/watch.ts`: `inspect(env, databaseId): Promise<{ title: string; titleProp: string; statusProp?: string; dateProp?: string; urlProp?: string }>`; the chosen database and mapped property names are stored in `a_notion` (Task 0.1). `push(q, env, gapId): Promise<{ pageId, url }>` creates a draft page with the brief as blocks and sets `a_gaps.notion_page_id`. `watchJob: Job` (`notion-watch`, daily): reads the status of every pushed page; a status in SD's `PUBLISHED_VALUES` moves the gap to published (and sets the measure date).
- `PUT content/suggestions?notion=1` `{ database }` picks the database (the page lists the databases the integration can see).

- [ ] **Step 1: Write the failing tests** in `notion.test.ts` with Notion mocked: `inspect maps title, status, date and URL properties by type`; `push writes the brief as blocks and links the gap`; `an integration not shared with the database answers a plain error naming that`; `a page set to Published in Notion moves the gap to published once`.
- [ ] **Step 2 to 4:** run, implement, run. Check: pick a database, Push to Notion from a card, the card shows "In Notion".
- [ ] **Step 5: Commit** `push briefs to Notion and read their status back`; open the W2 PR.

---

## Workstream 3: Keywords, topics and competitors (after W0)

Owns: `dataforseo.ts`, `keywords.ts`, `topics.ts`, `competitors.ts`, `page-content-keywords.js`, their tests, check, fixtures, the `content/keywords` and `content/competitors` router entries.

### Task 3.1: DataForSEO client with the monthly budget

**Interfaces:**
- `dataforseo.ts`, porting SD `keywords/dataforseo.ts` and `keywords/labs.ts`: Basic auth from `DATAFORSEO_LOGIN`/`DATAFORSEO_PASSWORD`; `call(q, env, path: string, body: unknown[]): Promise<{ ok: true; tasks: unknown[] } | { ok: false; error: string }>` checks `canSpend(q, env, 'dataforseo', 1, 0)` first and `record`s one unit per call; keyword data cached in `a_keywords` for `KEYWORD_TTL_DAYS = 30`; timeout `60_000` ms.

- [ ] **Step 1: Tests**: `the 201st call in a month is refused before it is sent`; `a cached keyword under 30 days is not fetched again`; `a 401 from DataForSEO is reported as the login being wrong`.
- [ ] **Step 2 to 5:** run, implement, run, commit.

### Task 3.2: Keyword targets and the topic map

**Interfaces:**
- `keywords.ts`, porting SD `keywords/targets.ts`, `research.ts`, `clean.ts`, `stage.ts`: `refreshTargets(q, env): Promise<{ added, updated }>` (on demand only; costs calls): candidate keywords from `a_gsc_rows` queries plus research seeds; `action = 'improve'` when the site already has a page ranking for it in the last 28 days (that page and position stored), else `write`. `research(q, env, seed: string)`.
- `topics.ts`, porting SD `keywords/topics.ts`: `topicsOf(q): Promise<Array<{ topic, keywords: string[], volume }>>` grouping targets.
- `GET content/keywords` `{ ok, configured, spend: { calls, cap }, targets: [...], topics: [...], refreshedAt }`; `POST content/keywords?action=refresh`; `POST content/keywords?action=research` `{ seed }`; `PUT content/keywords?keyword=` `{ status: 'rejected' | 'open' }`.
- Page: tiles (targets to write, to improve, calls used of cap), targets table with action and page, topic map as grouped lists, Refresh (says its cost in calls first), Research a keyword sheet, Reject.

- [ ] **Step 1: Tests**: `a query the site ranks for at position 8 becomes improve with its page; one it never ranks for becomes write`; `rejected targets stay rejected after a refresh`; `topics group by shared head terms`; check: locked without DataForSEO, Refresh confirm names the call count, table at 320.
- [ ] **Step 2 to 5:** run, implement, run, commit.

### Task 3.3: Competitors, war room and authority

**Interfaces:**
- `competitors.ts`, porting SD `competitors/war-room.ts`, `competitors/suggest.ts`, `backlinks/rank.ts`: competitors added by the team (`POST content/competitors` `{ domain, name, aliases? }`, `DELETE ?domain=`); AI share per competitor from `a_prompt_runs` answers in the last `AI_WINDOW_DAYS = 30` (named in text by name or alias, cited by domain), free; organic footprint and top keywords (`KEYWORD_LIMIT = 200`) from DataForSEO on demand (`POST ?action=refresh&domain=`), into `a_competitor_snapshots`; keyword gaps the competitor ranks for and the site does not, with `MIN_GAP_VOLUME = 50`; authority and backlinks for the site and each competitor into `a_authority`; suggested competitors from domains cited most in answers.
- `GET content/competitors` `{ ok, configured, competitors: [{ domain, name, aiNamed, aiCited, organicKeywords, authority, gaps: [...] }], suggested: [...], site: { authority } }`.
- Page: the war room table, a sheet per competitor with its keyword gaps (each with "Make a suggestion", which `POST`s to `content/suggestions` with kind `competitor-gap`), Add competitor, suggested competitors to add.

- [ ] **Step 1: Tests**: `AI share counts named and cited separately and ignores failed answers`; `keyword gaps need 50 volume and a keyword the site does not rank for`; `refresh spends 2 calls per competitor and stops at the cap`; check: add a competitor, open its sheet, make a suggestion, axe.
- [ ] **Step 2 to 5:** run, implement, run, commit; open the W3 PR.

---

## Workstream 4: Site health and the AI audit (after W0)

Owns: `firecrawl.ts`, `pagespeed.ts`, `health.ts`, `audit.ts`, `page-content-health.js`, `page-ai-audit.js`, their tests, check, fixtures, the `content/health` and `ai/audit` router entries and the `health` and `audit` jobs.

### Task 4.1: Crawl, checks and PageSpeed

**Interfaces:**
- `firecrawl.ts`: `crawl(env, url, { limit }): Promise<{ ok, pages: Array<{ url, status, html, markdown, title, meta }> } | { ok: false, error }>` against `https://api.firecrawl.dev/v2`, timeout `120_000`.
- `pagespeed.ts`, porting SD `health/pagespeed.ts`: `run(env, url, strategy: 'mobile' | 'desktop')`, timeout `90_000`, key optional.
- `health.ts`, porting SD `health/audit.ts`: checks `broken-page`, `noindex-with-traffic`, `missing-title`, `long-title`, `duplicate-title`, `missing-meta-description`, `missing-alt-text`; severity raised when the page has Search Console impressions in 28 days; `reconcile`: still present updates `last_seen`, gone sets `resolved_at`. `healthJob: Job` (`health`, weekly, enabled when `FIRECRAWL_API_KEY` is set): crawl up to 150 pages in batches, PageSpeed for the top 10 pages by impressions (or the home page), `more` until done.
- `GET content/health` `{ ok, configured, lastCrawlAt, issues: [...], resolved: n, pagespeed: [...] }`; `POST ?action=run` (Run now, lease shared with the job).
- Page: tiles (open issues, high severity, pages crawled, mobile performance), issues table with severity and traffic, PageSpeed table, Run now.

- [ ] **Step 1: Tests**: `noindex on a page with impressions is high, on one without is low`; `a fixed issue is resolved, not deleted`; `a page title with <script> is stored as text and escaped on the page` (check); `Run now while the weekly crawl holds the lease says it is already running`.
- [ ] **Step 2 to 5:** run, implement, run, commit.

### Task 4.2: The AI audit

**Interfaces:**
- `audit.ts`, porting SD `audit/run.ts`, `checks.ts`, `grade-page.ts`, `grade-site.ts`, `ai-visibility.ts`, `suggest-prompts.ts`, `cost.ts`, `fetch.ts`, `pagespeed-phase.ts`: `POST ai/audit` `{ domain }` (the site's own domain or a competitor's; any other domain is allowed but labeled "Other site"), queues an `a_audits` row; `auditJob: Job` (`audit`, continuous) runs it in steps (site signals, crawl with `CONCURRENCY = 4` up to 150 pages, page pillars, PageSpeed, AI visibility prompts through Monid under `canSpend('monid')`), writing `step` and `progress`, `more` until done. Pillars: site `aiAccess, aiVisibility, renderability, structuredData, answerability, performance, eeat, technical`; page `renderability, structuredData, answerability, eeat, technical` with SD's labels and weights; `AUDIT_FORMULA_VERSION = 2`. No public link.
- `GET ai/audit` (list), `GET ai/audit?id=` (one, with pages and the report as Markdown on `&md=1`).
- `page-ai-audit.js`: run an audit (domain field prefilled with the site's domain, competitor domains offered), progress while running, the report (overall score, pillar scores, top findings, AI visibility transcripts, pages table), Copy report and Download `.md`, past audits list.

- [ ] **Step 1: Tests** (Firecrawl, PageSpeed and Monid mocked): `an audit runs to done across several cron runs and survives a failure in the crawl step`; `pillar scores match SD's weights on a fixed page`; `the AI visibility pillar ignores failed answers`; `the cost meter stops AI calls at the Monid cap and the report says so`; check: run an audit, see progress, open the report, Copy and Download, axe, 320.
- [ ] **Step 2 to 5:** run, implement, run, commit; open the W4 PR.

---

## Workstream 5: AI monitoring extras, visibility score, content index (after W0)

Owns: `answers.ts`, `score.ts`, `embed.ts`, `content-index.ts`, the Target prompts additions in `page-ai.js` (not its summary), their tests and `checks/ai-extras.mjs`, the `ai/answers` router entry and the `score` and `content-index` jobs. May edit `prompts.ts` read paths only (list and detail responses), not its checking or spend.

### Task 5.1: Competitors named, engines that disagree, prompt ideas, tone

**Interfaces:**
- `answers.ts`, porting SD `citations/parsers/*`, `citations/prompt-detail.ts`, `find_platform_divergence`, `citations/suggest-prompts.ts`: `competitorsIn(answerText, sources, competitors): Array<{ domain, named, cited }>` (from `a_competitors`); `divergence(q): Promise<Array<{ promptId, cited: string[], notCited: string[] }>>` (prompts where some engines cite the site and others do not, latest ok answers only); `promptIdeas(q, env): Promise<string[]>` (from Search Console queries phrased as questions and keyword targets, no AI call); `tone(env, text): Promise<'positive' | 'neutral' | 'negative' | null>` through OpenAI or Gemini when `configured(env, 'embeddings')`, else null (shown as "Not checked").
- `prompts.ts` list adds per prompt `competitors: [{ domain, named, cited }]` and `tone` per latest answer; `GET ai/answers?view=divergence|ideas`.
- `page-ai.js` Target prompts: a Competitors column in the prompts table, "Engines disagree" card, "Prompt ideas" card with Add, tone in the prompt sheet.

- [ ] **Step 1: Tests**: `a competitor named in the text but not cited counts as named only`; `divergence lists a prompt cited by ChatGPT and not by Perplexity, and ignores a failed answer`; `prompt ideas come from question-shaped queries with impressions`; `tone is null without a key`; check: the new cards and column, Add from an idea.
- [ ] **Step 2 to 5:** run, implement, run, commit.

### Task 5.2: Visibility score and history

**Interfaces:**
- `score.ts`, porting SD `score/compute.ts` and `history/queries.ts`: `scoreJob: Job` (`score`, daily) computes one `a_scores` row for yesterday. Parts: search (weight `0.5`, from `a_gsc_rows` impressions and impression-weighted position with `POSITION_FLOOR = 30` per SD), AI (weight `0.35`, the cited share of the latest ok answers per prompt and engine), engagement (weight `0.15`, the package's engaged-visit rate for the day from `a_events`). A part with no data is left out and the weights are renormalized; with no parts there is no row. `GET content/summary` returns `{ ok, score: { today, prev28, byDay }, parts }` plus what W7 adds.

- [ ] **Step 1: Tests**: `a site with only AI data scores from AI alone`; `no data, no row`; `the score is 0 to 100 and matches a hand computation on fixed inputs`; `failed answers are left out of the AI part`.
- [ ] **Step 2 to 5:** run, implement, run, commit.

### Task 5.3: Site content index

**Interfaces:**
- `embed.ts`, porting SD `content/embed.ts`: `embed(env, texts: string[]): Promise<{ model: string; vectors: number[][] } | null>`, OpenAI first when `OPENAI_API_KEY` is set, else Gemini, both at 1536 dimensions; null without a key.
- `content-index.ts`, porting SD `content/crawl.ts` and `index-site.ts`: `indexJob: Job` (`content-index`, weekly, enabled with an embeddings key): pages from the sitemap, text chunks of about 800 words, embeddings stored per model in `a_content_chunks`. `similar(q, env, text: string, k: number): Promise<Array<{ url, score }>>` by cosine in TypeScript, filtered to one model.

- [ ] **Step 1: Tests**: `similar returns the closest pages and never mixes models`; `without a key the job is disabled and similar returns an empty list`; `a re-index replaces a page's chunks`.
- [ ] **Step 2 to 5:** run, implement, run, commit; open the W5 PR.

---

## Workstream 6: Agent access (after W1 to W5 are merged into `feat/search-rollup`)

### Task 6.1: The per-site MCP endpoint

**Files:** Create `core/server/mcp.ts`; replace the `mcp` router stub; Test `core/test/mcp.test.ts`.

**Interfaces:**
- `POST mcp` speaks MCP over Streamable HTTP (JSON-RPC: `initialize`, `tools/list`, `tools/call`; no session state needed), authed with `Authorization: Bearer <ANALYTICS_MCP_KEY>` (timing-safe; `401` when wrong, `503` when unset). No browser session, no Origin check (agents are not browsers). Each call logged to `a_mcp_calls` without arguments.
- Tools, each a thin wrapper over the workstream modules, named as in SD `mcp/server.ts` where the tool still applies: `get_client` (this site), `get_client_modules`, `search_queries`, `sync_gsc`, `list_gaps`, `get_gap`, `create_gap`, `update_gap`, `schedule_gap`, `list_calendar`, `get_content_pipeline`, `push_to_notion`, `inspect_notion_database`, `get_brief`, `research_keywords`, `get_keyword_data`, `list_keyword_targets`, `reject_keyword_target`, `refresh_keyword_targets`, `get_topic_map`, `suggest_competitors`, `get_war_room`, `refresh_war_room`, `get_domain_authority`, `get_stored_authority`, `refresh_domain_authority`, `get_site_health`, `run_site_audit`, `list_ai_citations`, `get_prompt_detail`, `run_ai_platform_prompts`, `find_platform_divergence`, `list_alerts`, `get_client_content`, `index_client_site`, `list_audits`, `get_audit`, `create_audit`, `suggest_audit_prompts`. Not carried: `list_clients`, `set_client_module`, `share_audit`, `check_backlinks_plan` (covered by `get_domain_authority`). Tool results that come from failed outside calls carry `error` and are never empty successes.

- [ ] **Step 1: Tests**: `no key is 503, a wrong key is 401`; `tools/list returns exactly the tools above with input schemas`; `list_gaps then update_gap moves a gap like the page does`; `a paid tool refuses past its cap with the same message as the page`; `the call log never stores arguments`.
- [ ] **Step 2 to 5:** run, implement, run, commit; open the W6 PR.

---

## Workstream 7: Integration, docs, and the Bloom Preview (last)

### Task 7.1: Content summary and AI search summary

**Files:** `page-content.js` (summary), `page-ai.js` (summary only), `checks/content-summary.mjs`, `fixtures/content-summary.mjs`; `content/summary` gains `{ suggestions: counts, published28: [...with verdicts], search: { clicks, prev }, health: { open, high }, keywords: { write, improve } }`.

- Content summary: the visibility score with its history chart and parts, open suggestions with the top three, what was published and what it did, and one card per area linking to its page. AI search summary: the Cited tile (PR 24) plus the AI part of the score and an AI audit card.

- [ ] **Step 1 to 5:** check first (a new site shows locked cards per missing key and no broken values; a full site shows the score and every card), implement, run every gate, commit.

### Task 7.2: Docs and the release notes

- `INSTALL.md`: the catch-all route (step 4), the cron path `/admin/api/cron`, `maxDuration` 300, and every new setting in step 7 with what it turns on and who creates it (client's own Google OAuth app set to "In production", DataForSEO, Firecrawl, PageSpeed, Notion integration shared with the database, OpenAI or Gemini, `ANALYTICS_MCP_KEY`).
- `CHANGELOG.md` `[Unreleased]`: Added, Fixed, and **Action needed** (migration; the catch-all route file; the cron path change from `/admin/api/prompts` to `/admin/api/cron`; the optional keys).
- `docs/mvp-contract.md`, `core/server/README.md`, `core/admin/README.md`: tables, routes, pages.
- Hub: link the design and this plan from `4th-street/web/analytics-dashboard-package/` and log the work.

- [ ] Write, run the dash scan (`grep -rnP "\x{2014}|\x{2013}"` on changed docs, expect nothing), commit.

### Task 7.3: Test on Bloom's Preview

- Brief the "Bloom Creativ website migration" session (`local_7b836116-086f-453c-9de9-c0391627044e`) to install `feat/search-rollup` on a Bloom branch and Preview, add the catch-all route and the cron, and run the migration on the Preview database.
- Isaac (Owner) adds Bloom's own keys for Preview: `MONID_API_KEY`, `CRON_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `FIRECRAWL_API_KEY`, `NOTION_TOKEN`, optionally `PAGESPEED_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY`, `ANALYTICS_MCP_KEY`. Connect Search Console happens on Bloom's production domain only, so the Preview test of Search Console reads the grant made there.
- Walk every page on the Preview with real data, run one Target prompt, one audit, one keyword refresh, one push to Notion, and one MCP `tools/list` from Claude Code. Record results and costs.
- [ ] Report findings; fix on `feat/search-rollup`; then ask Isaac for the merge to `main` and the release tag.

---

## Sunset (after release and install on every Search Dashboard client; not part of this build)

List the Search Dashboard's clients read-only, confirm each runs the release, find prospect audits a home, then stop its crons, keep one database dump, archive the repo, pause its Supabase project and Vercel deploy, and rotate its shared keys. Each step needs Isaac's yes.
