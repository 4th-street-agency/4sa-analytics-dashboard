# Heatmaps and A/B tests Implementation Plan

> For agentic workers: use superpowers:test-driven-development per task. Do not commit; the lead commits. Do not edit files owned by another task.

**Goal:** Add click and scroll heatmaps and edge-split, Bayesian-on-leads A/B tests to the core package, under a new Optimize menu group.

**Architecture:** The tracker gains a `heat` beacon (clicks in chunks, scroll depth at flush) and reads A/B cookies onto pageview and lead events. Collect validates and stores heat in two new tables and the assignments in `a_events.ab`. `heat.ts` and `ab.ts` answer the admin pages through the catch-all; `ab/active` is a public cached config read by `core/edge/ab-middleware.ts`, a framework-agnostic Vercel Routing Middleware that assigns a sticky cookie and rewrites variant B. Stats are a seeded Monte Carlo Beta-Binomial in `ab-stats.ts`.

**Tech stack:** Node 22 type stripping, PGlite tests, plain ES2019 tracker, vanilla admin JS, Playwright headless checks.

**Spec:** the scheduled task prompt `analytics-ab-heatmaps-2026-11-12` (Isaac, 2026-11-11), summarized in Global Constraints.

## Global Constraints

- Schema: only `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Never edit an existing CREATE TABLE. (Done by the lead in `core/db/schema.sql`, see the Optimize block at the end.)
- Before the migration every new route answers 503 `{ ok:false, message:'... needs the database migration. Run it (INSTALL.md step 3), then reload.' }` (Postgres `42P01`/`42703`), never 500. Collect and the tracker keep working: new fields are dropped, never an error.
- Privacy: no text content, no form values, no query strings, no new IP storage.
- Package neutral: no client names or domains (use `sample.test`). No em dashes or en dashes in anything people read.
- Keep sparklines on KPI tiles, topic score rings, the word "cited".
- Headless browsers only. No outside network in tests (`env.fetch` mocked). No GitHub compute.
- Signed in on every admin route except `ab/active`; `sameOrigin` on every write; the client has the same access as the team.
- Internal (`is_internal`) and test (`is_test`) traffic stays out of every figure. Production only unless `?env=` as on `data`.

## Shared contracts

### No-track flag
- Query `_4sa_nt=1` or `window.name === '_4sa_nt'`: the tracker does nothing at all (no listeners, no beacons, no `window.__4saAnalytics`). The admin heatmap iframe sets both. The middleware serves control and sets no cookie when the query has `_4sa_nt`.

### Tracker heat beacon (type `heat`)
`{ type:'heat', visitor, session, path, pv, device:'desktop'|'tablet'|'mobile', clicks?:[Click], scroll?:0..100, test?, internal? }`
- `pv`: a random id per pageview (same id format as session).
- `device` from `innerWidth`: `< 768` mobile, `< 1024` tablet, else desktop.
- Click: `{ s, rx, ry, x, y, h }` or `{ s, f:1, x, y, h }` for a form field (input, textarea, select, contenteditable; password included). `s` a selector at most 200 chars and 6 levels (id wins and stops the walk; then `[data-*]` with a short value; then `tag:nth-of-type(n)`), `rx`,`ry` 0..1 rounded to 3 places, `x` page x / document width 0..1, `y` page y px integer, `h` document height px integer.
- Sent when 10 clicks are buffered, and at the flush (visibilitychange hidden, pagehide, navigation) with the rest and `scroll`. At most 50 clicks per pageview. `scroll` is sent only when it grew since the last send.
- Sampling: `data-heat-sample="0.25"` on the script tag (0 to 1, default 1), decided once per session; `data-heat="off"` turns heat off.
- A/B: every pageview and lead carries `ab: { "<test id>": "<variant key>" }` read from cookies `_4sa_ab_<id>`, when any.

### Collect
- `heat` events: validated by `parseHeat(input)` in `collect.ts`; at most 10 clicks per beacon (beyond is refused 400), each field clamped; selector `^[A-Za-z0-9_\-#.:\[\]()=" >*]+$` at most 200; path cleaned like `cleanPath`. Same bot rule, same rate limit, same 4 KB cap. Inserted into `a_heat_clicks` and upserted into `a_heat_scroll` (`depth = GREATEST`). A missing table (`42P01`) drops the event and still answers 204.
- `ab` on pageview and lead: at most 5 entries, keys `^[a-z0-9]{6,16}$`, values `^[a-z0-9-]{1,20}$`; anything else dropped (not refused). Stored in `a_events.ab`; missing column falls back to the old insert.

### Heat API (`core/server/heat.ts`, route `heatmaps`)
`GET /admin/api/heatmaps?p=28|from=&to=&path=&device=desktop|tablet|mobile&env=`
`200 { ok, from, to, device, pages:[{ path, clicks }], path, total, fallback:0, fields, clicks:[{ s, rx, ry, x, y, h, n }], elements:[{ s, count, share }], scroll:{ views, bands:[{ pct:25|50|75|100, reached, share }] }, retentionDays }`
- `pages` are paths with clicks in the window, by click count, at most 200. `path` defaults to the first page. `clicks` groups identical (s, rx, ry rounded to 2 places) with count `n`, at most 3000 rows; `fields` is the count of form-field clicks. `elements` the top 20 selectors. 401 signed out, 503 before migration.
- Job `heat-retention` (daily) deletes rows older than `ANALYTICS_HEAT_DAYS` (1 to 365, default 90) from both tables.

### A/B API (`core/server/ab.ts`, routes `ab` and `ab/active`; stats in `core/server/ab-stats.ts`)
- Test: `{ id, name, controlPath, variants:[{ key, label, path, weight }], status, goal:'leads', startedAt, stoppedAt, winner, createdBy, createdAt, updatedAt }`. `id` 10 lowercase base36 chars. The first variant is the control, key `a`, path = controlPath; others `b`, `c`. 2 to 3 variants, weights integers 1 to 99 summing to 100 (default 50/50). Paths cleaned like collect, no query, not `/admin` or `/api`.
- `GET ab` -> `{ ok, tests:[Test & { leader: { key, label, pBest } | null }], maxRunning: 5 }`.
- `GET ab?id=` -> `{ ok, test, results }` where results = `{ variants:[{ key, label, path, visitors, leads, rate, pBest, lift:{ mean, low, high } | null }], days, verdict:{ state:'keep-running'|'winner', winner?, missing:[string] }, daily:[{ day, <key>:{ visitors, leads } }] }`.
- `POST ab` `{ name, controlPath, variants }` -> 201 draft. `PUT ab?id=` edit, draft only (409 otherwise). `POST ab?id=&action=start|stop|winner` (`winner` body `{ key }`, allowed when running or stopped; sets status `won`, stopped_at). `DELETE ab?id=` draft only. 409 on a second running test for the same control path or more than 5 running.
- `GET ab/active` (public, no session) -> `{ tests:[{ id, path, variants:[{ key, path, weight }] }] }`, header `cache-control: public, s-maxage=60, stale-while-revalidate=300`. No names, no results. Before the migration: `{ tests: [] }` with the same caching, never 503 (the edge must just serve control).
- Visitors per variant: distinct `visitor` with a production, non-test, non-internal pageview whose `ab->>id` is the key, since started_at (to stopped_at). Leads: distinct visitors with a counted lead (`leadKinds(env)`, removed leads left out) carrying the same assignment.
- Stats: Beta(1,1) prior, `pBest(variants, { draws: 20000, seed: 1 })` with mulberry32 and Marsaglia-Tsang gamma; lift vs control = (pV - pA)/pA, 90% interval from the same draws. Verdict winner when some variant P(best) >= 0.95, every variant >= 100 visitors, and >= 7 days run; else keep-running with `missing` in plain words ("Variant B needs 37 more visitors", "2 more days", "No variant is 95% likely to be best yet").

### Edge (`core/edge/ab-middleware.ts`)
- `export default middleware(request)`, `export const config = { matcher: [...] }`, and `export function createMiddleware(opts:{ fetch?, now?, random?, timeoutMs?:75, cacheMs?:30000, configUrl? })` for tests.
- Only GET (and HEAD) to a path that is a running test's control path. Never `/admin`, `/api`, `/_` paths, or files with an extension. Bots (known crawler UA regex) and `_4sa_nt` get control, no cookie.
- Variant from cookie `_4sa_ab_<id>` when it names a current variant, else weighted random, then `Set-Cookie: _4sa_ab_<id>=<key>; Path=/; Max-Age=7776000; SameSite=Lax; Secure`.
- Control: `x-middleware-next: 1` response (plus the cookie). Other variant: `x-middleware-rewrite: <absolute variant URL with the original query>` (plus the cookie). No dependency on `@vercel/edge`.
- Any fetch error, non-200, bad JSON or timeout: control and no cookie.

### Admin (`core/admin/files/page-optimize.js`, `page-heatmaps.js`, `page-ab.js`)
- Menu group `optimize` ("Optimize"), after Content and before Page map, kids `heatmaps` (Heatmaps) and `ab` (A/B tests); a group summary page with one card per page.
- Heatmaps: page picker, Desktop/Tablet/Mobile toggle, the period control, an iframe of `<path>?_4sa_nt=1` named `_4sa_nt` at the device width (1280/834/390), canvas overlay, fallback count, scroll fold lines per 25%, side list. Framing refused (no load, or `contentDocument` unreadable or empty after 4 s) shows a plain message with the fix (allow `SAMEORIGIN` framing on site pages).
- A/B tests: list, create sheet, Start/Stop/Declare winner confirms, results with P(best), lift and interval, a daily cumulative chart, and the "what to do now" line.

## Tasks and owners

1. Lead: schema (done), router entries, INSTALL, CHANGELOG, READMEs, gates, PR.
2. Tracker + collect: `core/tracker/tracker.js`, `core/tracker/test.mjs`, `core/tracker/README.md`, `core/server/collect.ts`, `core/test/collect-heat.test.ts`.
3. Heat server: `core/server/heat.ts`, `core/test/heat.test.ts`.
4. A/B server, stats and edge: `core/server/ab.ts`, `core/server/ab-stats.ts`, `core/edge/ab-middleware.ts`, `core/test/ab.test.ts`, `core/test/ab-stats.test.ts`, `core/test/ab-middleware.test.ts`.
5. Admin: `core/admin/files/page-optimize.js`, `page-heatmaps.js`, `page-ab.js`, menu wiring in `proto-app.js`, `admin-data.js`, `index.html`, CSS, `core/admin/checks/heatmaps.mjs`, `core/admin/checks/ab-tests.mjs`, `core/admin/fixtures/optimize.mjs`.

## Review Focus

- A selector that no longer matches after a site redesign: fall back to page position and count it.
- A visitor who already has a cookie for a variant later removed: reassign, never 500 or loop.
- A test stopped and restarted: counted only inside its own run window.
- Pages that set `X-Frame-Options: DENY`: plain message, never a blank box.
- The tracker on a page loaded with `_4sa_nt` that then navigates in the frame: still records nothing (window.name).
