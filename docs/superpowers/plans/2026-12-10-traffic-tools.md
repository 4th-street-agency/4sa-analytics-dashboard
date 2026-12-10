# Traffic and leads tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two free, read-only agent tools, `get_traffic` and `list_leads`, that give a site's agents the same visits, sources and leads the dashboard pages show, per page and per date range.

**Architecture:** A new read module `core/server/traffic.ts` runs its own SQL on `a_events` under the dashboard's shared `WINDOW` filter and attributes each visitor with the dashboard's own `attr`. `mcp.ts` wraps it in two tools, with the window parsed by `windowOf`, so the rules match the pages.

**Tech Stack:** TypeScript on Node 22, Postgres SQL (PGlite in tests), node:test.

**Spec:** `docs/superpowers/specs/2026-12-10-traffic-tools-design.md`

## Global Constraints

- Same exclusions as the dashboard: build every query on `WINDOW` from `data.ts` (test out, internal out, removed leads out, `mailto:?` shares out). Internal traffic is never included (`$5` false).
- Same attribution: each visitor once, under the source of their first event in the window; their leads go to that source.
- `leads` counts only the kinds in `leadKinds(env)`; `calls`, `forms` and `emails` always count their own events.
- No visitor id, session id, IP or user agent in any answer.
- Tool text says "agent" and names no vendor (the smoke check enforces it). Both tools end their description with "Free." and are `readOnly: true`.
- No migration, no new setting, no em or en dashes in any text written for people.
- `env` is `production` (default) or `preview` (reuse `abEnv`).
- Run heavy commands through `bash ~/.claude/skills/orchestrating-subagents/scripts/heavy.sh`, with `/opt/homebrew/opt/node@22/bin` first on PATH.

## Review Focus

1. A page filter that matches nothing (a typo like `/contact/thank-you/`): the answer is all zeros with `rows: []`, never an error. Test in Task 1.
2. `match: 'starts'` with `/` must not double count: totals equal the unfiltered totals. Test in Task 1.
3. A conversion page the visitor reached before the window started does not count; one reached on the window's last local day does. Test in Task 1.
4. A removed lead and a `mailto:?subject=` click never appear in `list_leads` or in any count. Test in Task 1.
5. `from` after `to`, a future `to`, or more than 365 days answers the tool error with `windowOf`'s own words, not a JSON-RPC error. Test in Task 2.

---

### Task 1: The read module

**Files:**
- Create: `core/server/traffic.ts`
- Modify: `core/server/data.ts:276-287` (export `attr` and `type Attr`; no behaviour change)
- Test: `core/test/traffic.test.ts`

**Interfaces:**
- Consumes: `WINDOW`, `attr`, `type Window`, `type LeadKind` from `data.ts`; `type Query` from `shared.ts`.
- Produces:
  - `export type Match = 'is' | 'starts'`
  - `export type By = 'total' | 'day' | 'page' | 'source'`
  - `export interface Counts { visitors: number; sessions: number; pageviews: number; calls: number; forms: number; emails: number; leads: number; conversions?: number }`
  - `export interface TrafficQuery { env: string; w: Window; tz: string; kinds: readonly LeadKind[]; path?: string; match?: Match; conversionPath?: string; conversionMatch?: Match }`
  - `export async function getTraffic(q: Query, t: TrafficQuery, by: By): Promise<{ window: { from: string; to: string; prevFrom: string; prevTo: string }; totals: Counts; previous: Counts; rows: Array<Counts & Record<string, string>> }>`. Row keys: `day` (YYYY-MM-DD) for `day`; `path` for `page`; `channel`, `source`, `medium`, `campaign` for `source`. `total` has `rows: []`. `page` and `source` rows: at most 100, by visitors then leads, descending.
  - `export async function listLeads(q: Query, t: TrafficQuery, kind: 'call' | 'form' | 'email' | undefined, limit: number): Promise<{ count: number; cut: boolean; leads: Array<{ at: string; kind: string; counted: boolean; page: string; landing: string; channel: string; source: string; medium: string; campaign: string; keyword: string; device: string; target: string }> }>`. `at` is local `YYYY-MM-DD HH:MM`, newest first.

- [ ] **Step 1: Write the failing tests** in `core/test/traffic.test.ts`, seeded with `history()` plus hand-made events, as `data.test.ts` does:
  - `getTraffic total matches the dashboard`: for `p=28`, `totals.visitors`, `pageviews`, `sessions`, `calls`, `forms`, `emails`, `leads` equal `data()`'s `traffic.visitors`, `traffic.views`, `traffic.sessions`, `leads.calls`, `leads.forms`, `leads.emails` and `leads.total`; `previous.visitors` equals `traffic.prevVisitors`.
  - `by source sums to totals`: the sum of `rows[].visitors` equals `totals.visitors`, and the sum of `rows[].calls` equals `totals.calls`.
  - `by day has one row per day`: 28 rows, oldest first, the first `day` equal to `w.from`.
  - `path filter`: with `path: '/contact'`, `visitors` equals the distinct visitors with a `/contact` pageview, and `pageviews` counts only `/contact` views.
  - `starts with / equals no filter` (Review Focus 2).
  - `no match is zeros` (Review Focus 1): `path: '/nope'` gives every count 0 and `rows: []` for `by: 'page'`.
  - `conversion page`: visitor A views `/contact/thank-you` in the window, visitor B only before it, visitor C on the last local day: `totals.conversions` is 2, credited to A's and C's first sources in `by: 'source'` and to their landing pages in `by: 'page'` (Review Focus 3).
  - `listLeads hides removed and share clicks` (Review Focus 4): a removed lead (row in `a_lead_removals`) and a `mailto:?subject=x` lead are absent; `count` excludes them.
  - `listLeads fields`: newest first, `kind` filter works, `counted` is false for `email` when `kinds` is `['form', 'call']`, `cut` is true when `count > limit`, and `JSON.stringify` of the answer contains no seeded visitor id.

- [ ] **Step 2: Run and see them fail.** `cd core && node --test test/traffic.test.ts`. Expected: FAIL, cannot find `../server/traffic.ts`.

- [ ] **Step 3: Implement `traffic.ts`.** Parameters follow `WINDOW`: `$1` env, `$2` from, `$3` to, `$4` tz, `$5` false, then the rest. First-event attribution per visitor as `fv` in `WINDOW_SQL` (`DISTINCT ON (visitor) ... ORDER BY visitor, ts, id`), landing page as the first pageview of that visitor's first session. With `path`, restrict visitors to those with a matching pageview, and pageviews and leads to matching paths; `starts` is `path LIKE $n || '%'` with `%` and `_` escaped. Conversions: `EXISTS` a matching pageview in the window for that visitor. Days are local days in `tz`, zero-filled. `previous` runs the same totals over `prevFrom`..`prevTo`. Group `source` rows by `attr()` in TypeScript, from rows grouped by `channel, referrer_host, utm_source, utm_medium, utm_campaign` in SQL.

- [ ] **Step 4: Run and see them pass.** `cd core && node --test test/traffic.test.ts test/data.test.ts`. Expected: all pass.

- [ ] **Step 5: Commit.** `git add core/server/traffic.ts core/server/data.ts core/test/traffic.test.ts && git commit -m "Traffic read module: visits, sources, leads and conversions per page and range"`

### Task 2: The two tools

**Files:**
- Modify: `core/server/mcp.ts` (two `tool(...)` calls after `get_heatmap`, one line in `INSTRUCTIONS`)
- Modify: `core/test/core-tools.mjs` (add `'get_traffic', 'list_leads'`), `core/test/core-tools.test.ts` (61)
- Modify: `core/server/README.md:86` (61 tools, one sentence on the two), `docs/mvp-contract.md` if it counts tools, `INSTALL.md:246` (add "traffic and leads" to what agents can read)
- Test: `core/test/mcp-traffic.test.ts`

**Interfaces:**
- Consumes: `getTraffic`, `listLeads`, `TrafficQuery`, `By`, `Match` from Task 1; `windowOf`, `timezone`, `leadKinds` from `data.ts`; `nowOf` from `shared.ts`; `abEnv` in `mcp.ts`.
- Produces: tools `get_traffic` (args `from`, `to`, `days`, `env`, `path`, `match`, `by`, `conversionPath`, `conversionMatch`) and `list_leads` (args `from`, `to`, `days`, `env`, `kind`, `path`, `match`, `limit` 1 to 500, default 100). Both answer `done({ ...result })`.

- [ ] **Step 1: Write the failing tests** in `core/test/mcp-traffic.test.ts`, with the `setup`/`rpc`/`tool` helpers of `mcp-ab.test.ts`:
  - `read key lists both`: a read-scope agent key's `tools/list` includes `get_traffic` and `list_leads` with `readOnlyHint: true`, and calling each answers `ok: true`.
  - `get_traffic by source`: answers `window`, `totals`, `previous`, `rows`, and the totals equal `getTraffic` called directly.
  - `bad windows` (Review Focus 5): `{ from: '2026-10-10', to: '2026-10-01' }` answers `isError` with `from must be on or before to.`; a future `to` answers `to cannot be in the future.`; `{ days: 400 }` is refused by the schema.
  - `from without to` answers `isError` with `Use from and to as YYYY-MM-DD.`
  - `no vendor words`: neither description matches `/claude|codex|anthropic|openai|dataforseo|firecrawl/i`, and both end with `Free.`
  - `INSTRUCTIONS names the A/B tools`: `initialize`'s `instructions` contains `list_ab_tests` and `get_ab_test`.

- [ ] **Step 2: Run and see them fail.** `cd core && node --test test/mcp-traffic.test.ts test/core-tools.test.ts`. Expected: FAIL, unknown tool.

- [ ] **Step 3: Implement the tools.** Build the window by passing `from`/`to` or `p` (from `days`) as search params to `windowOf(new URL('https://x/?…'), nowOf(c.env), timezone(c.env))`; a string answer is `fail(it)`. Descriptions, exact:
  - `get_traffic`: `Visitors, sessions and pageviews for a date range, as on Traffic: the total, or by day, page or source (channel, source, medium, campaign), with calls, form sends and email clicks on each row. Each visitor counts once, under the source of their first visit in the range. path limits it to visitors who viewed that page; conversionPath counts the visitors who reached a page, such as a thank you page, by source and by landing page. Test and internal traffic are left out. Free.`
  - `list_leads`: `Every lead in a date range, newest first, as on Leads: the time, the kind (call, form or email), the page, the landing page, the source and the device, and the number, address or form name. counted says whether this site counts that kind as a lead. Removed leads are left out. No visitor is identified. Free.`
  - `INSTRUCTIONS` line: `For what works on the site: get_traffic and list_leads for visits, sources and leads, and list_ab_tests and get_ab_test for A/B results.`

- [ ] **Step 4: Run and see them pass.** `cd core && node --test test/mcp-traffic.test.ts test/core-tools.test.ts test/mcp.test.ts`. Expected: all pass.

- [ ] **Step 5: Commit.** `git add -A core INSTALL.md docs/mvp-contract.md && git commit -m "Agent tools: get_traffic and list_leads"`

### Task 3: Release 0.20.0

**Files:**
- Modify: `CHANGELOG.md` (`## [0.20.0] 2026-12-10: Traffic and leads for agents`, Added: the two tools and the instructions line; **Action needed:** none), `package.json` (0.20.0)

- [ ] **Step 1: Full gate**, once, through `heavy.sh`: core typecheck and tests, root tests, tracker test, `node core/admin/smoke.mjs`, and `node core/admin/check.mjs` with `ANALYTICS_TEST_MODULES` set. Expected: all pass, smoke reports the two new tools with no vendor words.
- [ ] **Step 2: Commit** `Release 0.20.0: traffic and leads for agents`, push the branch through `heavy.sh git push`, open the PR. No merge or tag without Isaac's yes.
